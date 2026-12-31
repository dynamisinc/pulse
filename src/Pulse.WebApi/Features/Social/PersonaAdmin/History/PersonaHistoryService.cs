namespace Pulse.WebApi.Features.Social.PersonaAdmin.History;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Identity.EasyLogin;

/// <summary>
/// Pre-exercise backdated post history for one persona (persona-management 04, #56): the shared gate (scope, persona,
/// lifecycle, archived, time limit), the all-or-nothing add, and the staff list. STAFF world. Scoped, matching the
/// request's <see cref="PulseDbContext"/>.
/// </summary>
/// <remarks>
/// <para>
/// <b>Scope (COR-001).</b> The exercise comes only from <see cref="IExerciseContext"/>. The persona is read through the
/// central query filter with the scope restated, so an unknown id and another exercise's persona are the same bare
/// <see cref="PersonaHistoryOutcome.NotFound"/>.
/// </para>
/// <para>
/// <b>The limit (Tom, decision 1).</b> A backdated post must be strictly before the exercise clock's scenario start
/// (<see cref="ExerciseRuntimeState.ClockScenarioStart"/>) when the clock has started, otherwise strictly before the
/// server's now. No new exercise setting.
/// </para>
/// <para>
/// <b>Lifecycle (decision 4).</b> Adding (and generating) is open in <c>build</c> and <c>staged</c> only; the legacy
/// <c>scheduled</c> literal reads as <c>build</c> (<see cref="ExerciseLifecycleStates.TryParse"/>), as the cast seed
/// (story 02) treats it. Listing is open in every state.
/// </para>
/// <para>
/// <b>Through the ingest funnel.</b> Each item is a top-level <c>controller-as-persona</c> post by the persona, written
/// by <see cref="PostIngestService.IngestSetupBatchAsync"/>: the same sanitizing, text rules, engagement-baseline rules
/// and one XC-004 <c>post</c> event per post (its scenario time is the backdated instant), all in one unit of work,
/// stamped <see cref="Post.IsSetupContent"/>. The acting human is the staff user (COR-018).
/// </para>
/// </remarks>
public sealed partial class PersonaHistoryService
{
    /// <summary>The most setup posts the staff list returns (newest first).</summary>
    public const int ListCap = 500;

    private const string ControllerAsPersonaOrigin = "controller-as-persona";

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ExerciseFactsReader _exerciseFacts;
    private readonly PostIngestService _ingest;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<PersonaHistoryService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The persistence context (the request's unit of work).</param>
    /// <param name="exerciseContext">The server-resolved exercise scope, the only scope source.</param>
    /// <param name="exerciseFacts">The exercise's lifecycle status and time zone.</param>
    /// <param name="ingest">The post ingest funnel.</param>
    /// <param name="timeProvider">The server clock (the limit before the exercise clock starts).</param>
    /// <param name="logger">Operational log (who removed which history post). Never telemetry.</param>
    public PersonaHistoryService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ExerciseFactsReader exerciseFacts,
        PostIngestService ingest,
        TimeProvider timeProvider,
        ILogger<PersonaHistoryService> logger)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(exerciseFacts);
        ArgumentNullException.ThrowIfNull(ingest);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(logger);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _exerciseFacts = exerciseFacts;
        _ingest = ingest;
        _timeProvider = timeProvider;
        _logger = logger;
    }

    /// <summary>Whether history may be added in an exercise in <paramref name="status"/> (build or staged).</summary>
    /// <param name="status">The stored lifecycle status (legacy literals accepted).</param>
    /// <returns><c>true</c> for build (and legacy scheduled) and staged.</returns>
    public static bool IsHistoryOpen(string? status) =>
        ExerciseLifecycleStates.TryParse(status, out var state)
        && state is ExerciseLifecycleStates.Build or ExerciseLifecycleStates.Staged;

    /// <summary>
    /// Opens the write gate for <paramref name="personaId"/>: the scope, the persona (404), the lifecycle (409) and the
    /// archived persona (409), then the time limit. Used by add and by draft generation.
    /// </summary>
    /// <param name="personaId">The persona (route).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The open gate, or the refusal.</returns>
    public async Task<PersonaHistoryGate> OpenWriteGateAsync(Guid personaId, CancellationToken cancellationToken = default)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty
            || await _exerciseFacts.GetAsync(exerciseId, cancellationToken) is not { } facts)
        {
            return PersonaHistoryGate.Refused(PersonaHistoryOutcome.ScopeUnresolved);
        }

        var persona = await FindPersonaAsync(exerciseId, personaId, cancellationToken);
        if (persona is null)
        {
            return PersonaHistoryGate.Refused(PersonaHistoryOutcome.NotFound);
        }

        if (!IsHistoryOpen(facts.Status))
        {
            return PersonaHistoryGate.Refused(PersonaHistoryOutcome.Conflict, PersonaHistoryMessages.LifecycleClosed);
        }

        if (persona.ArchivedAt is not null)
        {
            return PersonaHistoryGate.Refused(PersonaHistoryOutcome.Conflict, PersonaHistoryMessages.PersonaArchived);
        }

        var limit = await ResolveLimitAsync(exerciseId, cancellationToken);
        var zoneId = string.IsNullOrWhiteSpace(facts.TimeZone) ? "UTC" : facts.TimeZone.Trim();
        return PersonaHistoryGate.Open(exerciseId, persona, limit, zoneId, ExerciseDay.ResolveTimeZone(zoneId));
    }

    /// <summary>
    /// Adds <paramref name="items"/> as backdated setup posts by the persona, all or nothing. Any refused item refuses
    /// the request, naming the item (1-based).
    /// </summary>
    /// <param name="personaId">The persona (route).</param>
    /// <param name="items">The parsed items (1..50).</param>
    /// <param name="staffUserId">The acting staff user (server-resolved; COR-018).</param>
    /// <param name="confirmParticipantAccount">The staff user means to write as a participant's own account (#1102).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status.</returns>
    public async Task<PersonaHistoryAddResult> AddAsync(
        Guid personaId,
        IReadOnlyList<PersonaHistoryItem> items,
        Guid staffUserId,
        bool confirmParticipantAccount,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(items);
        if (staffUserId == Guid.Empty)
        {
            throw new ArgumentException("Backdated history must record its staff user.", nameof(staffUserId));
        }

        var gate = await OpenWriteGateAsync(personaId, cancellationToken);
        if (gate.Outcome != PersonaHistoryOutcome.Ok)
        {
            return new PersonaHistoryAddResult(gate.Outcome, Error: gate.Error);
        }

        if (!confirmParticipantAccount
            && await PersonaAdminQueries.IsParticipantBoundAsync(_dbContext, gate.ExerciseId, personaId, cancellationToken))
        {
            return new PersonaHistoryAddResult(
                PersonaHistoryOutcome.Conflict, Error: PostAttributionResolver.ConfirmParticipantAccountMessage);
        }

        var requests = new List<CreatePostRequest>(items.Count);
        for (var index = 0; index < items.Count; index++)
        {
            var item = items[index];

            // A post with no visible text is no history. An over-long raw text is left to the funnel's own refusal (its
            // DoS guard runs before the sanitizer does).
            if (item.Text.Length <= PostIngestService.MaxRawTextLength
                && PostSanitizer.Sanitize(item.Text).Trim().Length == 0)
            {
                return Invalid(PersonaHistoryMessages.ForItem(index, PersonaHistoryMessages.ItemTextRequired));
            }

            if (item.ScenarioTime >= gate.Limit)
            {
                return Invalid(PersonaHistoryMessages.TimeNotBeforeLimit(index, gate.Limit, gate.Zone!));
            }

            requests.Add(new CreatePostRequest
            {
                Text = item.Text,
                ScenarioTime = item.ScenarioTime.ToUniversalTime().ToString("O"),
                TimeZone = gate.ZoneId,
                Backdate = true,
                EngagementBaseline = item.EngagementBaseline,
            });
        }

        var attribution = new PostAttribution
        {
            AuthorPersonaId = gate.Persona!.Id,
            Origin = ControllerAsPersonaOrigin,
            ActingHumanId = staffUserId.ToString(),
        };

        var batch = await _ingest.IngestSetupBatchAsync(requests, attribution, cancellationToken);
        return batch.Outcome switch
        {
            PostIngestOutcome.Created => new PersonaHistoryAddResult(
                PersonaHistoryOutcome.Ok,
                Posts: batch.Posts.Select(post => StaffPostDto.FromPost(post.Post!, post.ParticipantView)).ToList()),
            PostIngestOutcome.Invalid => Invalid(
                PersonaHistoryMessages.ForItem(batch.FailedIndex ?? 0, batch.ValidationError ?? string.Empty)),
            _ => new PersonaHistoryAddResult(PersonaHistoryOutcome.ScopeUnresolved),
        };

        static PersonaHistoryAddResult Invalid(string error) => new(PersonaHistoryOutcome.Invalid, Error: error);
    }

    /// <summary>
    /// Removes one backdated history post (Tom, review fold 2026-12-18, decision 1): a soft delete of a non-deleted SETUP
    /// post (<see cref="Post.IsSetupContent"/>) authored by <paramref name="personaId"/> in the resolved exercise. Open in
    /// build and staged only (the add's 409 text). An archived persona's history MAY be removed (archiving keeps the
    /// persona's content; tidying it away is still setup work, and nothing new is written).
    /// </summary>
    /// <remarks>
    /// <para>
    /// <b>Only setup history.</b> An unknown post, another persona's post, a live-run (non-setup) post, an already removed
    /// post and another exercise's post are all the same bare <see cref="PersonaHistoryOutcome.NotFound"/>: removing a
    /// run post stays the controller-only live take-down (<c>DELETE /api/staff/posts/{postId}</c>).
    /// </para>
    /// <para>
    /// <b>Soft delete, as the take-down does (XC-010).</b> One atomic, conditional <c>UPDATE … SET DeletedAt</c> through the
    /// scoped post set (central filter plus the restated scope, persona, setup flag and <c>DeletedAt IS NULL</c>), never a
    /// DELETE; the row, its media and its telemetry stay for the staff record. <c>DeletedAt</c> is stamped with the post's
    /// own scenario time: a scenario instant (COR-053, never the wall clock), and setup history never existed inside the
    /// run, so there is no run instant at which it was removed.
    /// </para>
    /// <para>
    /// <b>No live push (decision 3).</b> Unlike the take-down, nothing is broadcast (no <c>PostRemoved</c>): setup posts are
    /// never pushed live when added, so they are not pushed when removed either; a client drops the post on its next load.
    /// The take-down service is not reused for this reason (it always broadcasts), and because it would remove any post.
    /// </para>
    /// <para>
    /// <b>No server telemetry</b>, as the take-down: the console emits its one <c>steering_action</c>; the service writes
    /// an operational log line (not an XC-004 event).
    /// </para>
    /// </remarks>
    /// <param name="personaId">The persona (route).</param>
    /// <param name="postId">The history post (route).</param>
    /// <param name="staffUserId">The acting staff user (server-resolved; the log line only).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><see cref="PersonaHistoryOutcome.Ok"/> (204), NotFound, Conflict or ScopeUnresolved.</returns>
    public async Task<PersonaHistoryAddResult> DeleteAsync(
        Guid personaId,
        Guid postId,
        Guid staffUserId,
        CancellationToken cancellationToken = default)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty
            || await _exerciseFacts.GetAsync(exerciseId, cancellationToken) is not { } facts)
        {
            return new PersonaHistoryAddResult(PersonaHistoryOutcome.ScopeUnresolved);
        }

        if (await FindPersonaAsync(exerciseId, personaId, cancellationToken) is null)
        {
            return new PersonaHistoryAddResult(PersonaHistoryOutcome.NotFound);
        }

        if (!IsHistoryOpen(facts.Status))
        {
            return new PersonaHistoryAddResult(PersonaHistoryOutcome.Conflict, Error: PersonaHistoryMessages.LifecycleClosed);
        }

        var removed = await _dbContext.Posts
            .Where(post => post.Id == postId
                && post.ExerciseId == exerciseId
                && post.AuthorPersonaId == personaId
                && post.IsSetupContent
                && post.DeletedAt == null)
            .ExecuteUpdateAsync(
                setters => setters.SetProperty(post => post.DeletedAt, post => (DateTimeOffset?)post.CreatedScenarioTime),
                cancellationToken);
        if (removed == 0)
        {
            return new PersonaHistoryAddResult(PersonaHistoryOutcome.NotFound);
        }

        LogHistoryPostRemoved(exerciseId, personaId, postId, staffUserId);
        return new PersonaHistoryAddResult(PersonaHistoryOutcome.Ok);
    }

    /// <summary>
    /// The persona's setup posts (not deleted), newest scenario time first (Id tie-break), at most <see cref="ListCap"/>.
    /// Open in every lifecycle state.
    /// </summary>
    /// <param name="personaId">The persona (route).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome and, when found, the staff post DTOs.</returns>
    public async Task<PersonaHistoryAddResult> ListAsync(Guid personaId, CancellationToken cancellationToken = default)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return new PersonaHistoryAddResult(PersonaHistoryOutcome.ScopeUnresolved);
        }

        if (await FindPersonaAsync(exerciseId, personaId, cancellationToken) is null)
        {
            return new PersonaHistoryAddResult(PersonaHistoryOutcome.NotFound);
        }

        var posts = await _dbContext.Posts
            .AsNoTracking()
            .Where(post => post.ExerciseId == exerciseId
                && post.AuthorPersonaId == personaId
                && post.IsSetupContent
                && post.DeletedAt == null)
            .OrderByDescending(post => post.CreatedScenarioTime)
            .ThenByDescending(post => post.Id)
            .Take(ListCap)
            .ToListAsync(cancellationToken);

        return new PersonaHistoryAddResult(PersonaHistoryOutcome.Ok, Posts: posts.ConvertAll(StaffPostDto.FromPost));
    }

    /// <summary>
    /// The history limit: the exercise clock's scenario start when the clock has started, otherwise the server's now.
    /// </summary>
    /// <param name="exerciseId">The resolved exercise.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The limit instant (a post must be strictly before it).</returns>
    public async Task<DateTimeOffset> ResolveLimitAsync(Guid exerciseId, CancellationToken cancellationToken = default)
    {
        var clockStart = await _dbContext.ExerciseRuntimeStates
            .AsNoTracking()
            .Where(state => state.ExerciseId == exerciseId)
            .Select(state => state.ClockScenarioStart)
            .FirstOrDefaultAsync(cancellationToken);

        return clockStart ?? _timeProvider.GetUtcNow();
    }

    /// <summary>The persona in the resolved exercise (central filter plus the restated scope), or <c>null</c>.</summary>
    private Task<Persona?> FindPersonaAsync(Guid exerciseId, Guid personaId, CancellationToken cancellationToken) =>
        _dbContext.Personas
            .AsNoTracking()
            .FirstOrDefaultAsync(persona => persona.Id == personaId && persona.ExerciseId == exerciseId, cancellationToken);

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "History post {PostId} of persona {PersonaId} removed in exercise {ExerciseId} by staff user {StaffUserId}.")]
    private partial void LogHistoryPostRemoved(Guid exerciseId, Guid personaId, Guid postId, Guid staffUserId);
}

/// <summary>The outcome kind of a persona history call.</summary>
public enum PersonaHistoryOutcome
{
    /// <summary>Done (201 for add, 200 for list and drafts, 204 for delete).</summary>
    Ok,

    /// <summary>A body or item rule refused the request (400).</summary>
    Invalid,

    /// <summary>The persona (or, for delete, the setup post) is unknown or in another exercise (bare 404).</summary>
    NotFound,

    /// <summary>The lifecycle is closed or the persona is archived (409).</summary>
    Conflict,

    /// <summary>No exercise scope (401, fail closed).</summary>
    ScopeUnresolved,

    /// <summary>No generation provider is configured, or the provider failed (503).</summary>
    Unavailable,
}

/// <summary>The result of an add or list call.</summary>
/// <param name="Outcome">The outcome.</param>
/// <param name="Posts">The created (add) or listed (list) posts, staff shape.</param>
/// <param name="Error">The refusal text (400 / 409).</param>
public sealed record PersonaHistoryAddResult(
    PersonaHistoryOutcome Outcome,
    IReadOnlyList<StaffPostDto>? Posts = null,
    string? Error = null);

/// <summary>The opened (or refused) history write gate.</summary>
/// <param name="Outcome"><see cref="PersonaHistoryOutcome.Ok"/> when open.</param>
/// <param name="Error">The refusal text (409).</param>
/// <param name="ExerciseId">The resolved exercise.</param>
/// <param name="Persona">The persona row (untracked).</param>
/// <param name="Limit">The instant every backdated post must be strictly before.</param>
/// <param name="ZoneId">The exercise time zone id (telemetry <c>timeZone</c>).</param>
/// <param name="Zone">The resolved exercise time zone.</param>
public sealed record PersonaHistoryGate(
    PersonaHistoryOutcome Outcome,
    string? Error,
    Guid ExerciseId,
    Persona? Persona,
    DateTimeOffset Limit,
    string ZoneId,
    TimeZoneInfo? Zone)
{
    /// <summary>A refused gate.</summary>
    /// <param name="outcome">The refusal outcome.</param>
    /// <param name="error">The refusal text, if any.</param>
    /// <returns>The gate.</returns>
    public static PersonaHistoryGate Refused(PersonaHistoryOutcome outcome, string? error = null) =>
        new(outcome, error, Guid.Empty, null, default, "UTC", null);

    /// <summary>An open gate.</summary>
    /// <param name="exerciseId">The exercise.</param>
    /// <param name="persona">The persona.</param>
    /// <param name="limit">The limit.</param>
    /// <param name="zoneId">The zone id.</param>
    /// <param name="zone">The zone.</param>
    /// <returns>The gate.</returns>
    public static PersonaHistoryGate Open(Guid exerciseId, Persona persona, DateTimeOffset limit, string zoneId, TimeZoneInfo zone) =>
        new(PersonaHistoryOutcome.Ok, null, exerciseId, persona, limit, zoneId, zone);
}

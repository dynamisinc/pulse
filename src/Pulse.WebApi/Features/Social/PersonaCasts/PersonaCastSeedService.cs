namespace Pulse.WebApi.Features.Social.PersonaCasts;

using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Pulse.WebApi.Features.Social.PersonaLibrary;

/// <summary>What a cast seed did (#54). <see cref="PersonaCastEndpoints"/> maps each value to a status.</summary>
public enum PersonaCastSeedOutcome
{
    /// <summary>The seed ran (it may have created nothing, when every member was skipped). 200.</summary>
    Seeded,

    /// <summary>No cast with that id in the exercise's organization (unknown and foreign read the same). 404.</summary>
    NotFound,

    /// <summary>The exercise is not in build or staged, or the cast is archived. Nothing was written. 409.</summary>
    Conflict,

    /// <summary>The request's exercise scope is unresolved. Fails closed; nothing was read or written. 401.</summary>
    ScopeUnresolved,
}

/// <summary>The result of <see cref="PersonaCastSeedService.SeedAsync"/>.</summary>
/// <param name="Outcome">What the call did.</param>
/// <param name="Response">The created / skipped lists, for <see cref="PersonaCastSeedOutcome.Seeded"/>.</param>
/// <param name="Error">The 409 message.</param>
public sealed record PersonaCastSeedResult(
    PersonaCastSeedOutcome Outcome,
    PersonaCastSeedResponseDto? Response = null,
    string? Error = null);

/// <summary>
/// Seeds the caller's exercise with a cast in one action (persona-management 02, #54; COR-021): every member template
/// becomes an exercise-scoped <see cref="Persona"/> with derived state, through <see cref="PersonaCreateService"/>.
/// Scoped, matching the <see cref="PulseDbContext"/> unit of work.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (COR-001, COR-010).</b> The exercise comes only from <see cref="IExerciseContext"/>; the organization is
/// the exercise's own (<see cref="ExerciseFactsReader"/>). The cast read runs under the central organization filter AND
/// restates that organization, so another organization's cast is the bare 404, like an unknown id. Existing handles are
/// read through the scoped <c>Personas</c> set (archived personas included), so another exercise's personas never count.
/// </para>
/// <para>
/// <b>Rules (Tom, 2026-12-17).</b> Only in <c>build</c> or <c>staged</c> (legacy <c>scheduled</c> reads as build); an
/// archived cast is refused. Members run in cast order: an archived template is skipped ("template archived"); a handle
/// already held by any persona of the exercise, archived included, is skipped and left exactly as it is ("already in
/// this exercise"; staff edits win); every other template is created through
/// <see cref="PersonaCreateService.CreateForSeedAsync"/>: the template's fields, its avatar copied best-effort,
/// <c>PersonaTemplateId</c> set, the band's derived magnitude, and <c>JoinedAt</c> from
/// <see cref="PersonaCastSeeder.DeriveJoinedAt"/> (varied and before the exercise; a bad actor days old). The template's
/// <c>PersonaType</c> is the seeder's profile type vocabulary (the template parser checks it against
/// <see cref="PersonaCastSeeder.IsKnownPersonaType"/>), so it maps across unchanged.
/// </para>
/// <para>
/// <b>AI cast.</b> With <c>includeInAiCast</c>, each persona the seed CREATED is switched on through
/// <see cref="PersonaCastSwitch"/> (audit reason <see cref="PersonaCastSwitch.ReasonSeed"/>). A skipped persona is never
/// touched, so a participant-bound or archived persona never joins; a just-created persona is neither.
/// </para>
/// <para>
/// <b>One transaction.</b> The creates save one by one (the create service owns its save and handle-race handling), so
/// they run inside one explicit database transaction with the cast switches and the audit record; an unexpected failure
/// rolls every create back. Pulse configures no retrying execution strategy, so a plain
/// <c>BeginTransactionAsync</c> is the repo's pattern. A lost handle race inside the transaction is a skip (EF rolls the
/// failed insert back to its savepoint; the avatar copied for it is deleted again). A template the create rules refuse
/// (400) is a skip too ("template could not be created"), so one bad template never blocks the cast. An avatar copy
/// failure is "no avatar", never a failed seed. When the transaction rolls back, the blobs of the avatars copied during
/// this seed are deleted best effort (their rows rolled back with it); the original failure is what surfaces.
/// </para>
/// <para>
/// <b>After the commit.</b> Putting the switched-on personas into a running loop is best effort: a failure there is
/// logged and the seed still answers 200, because the personas and their castable values are committed (the next loop
/// start, or a re-seed, admits them).
/// </para>
/// <para>
/// <b>Audit, no telemetry.</b> One <see cref="OrgAuditEvent"/> <see cref="AuditKind"/> per seed,
/// <c>{ castId, created, skipped }</c>. The console emits the <c>steering_action</c> (<c>persona_cast_seed</c>).
/// </para>
/// </remarks>
public sealed partial class PersonaCastSeedService
{
    /// <summary>The org-audit kind of a seed.</summary>
    public const string AuditKind = "org.persona.cast-seeded";

    private const string SuccessOutcome = "success";

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ExerciseFactsReader _exerciseFacts;
    private readonly PersonaCreateService _createService;
    private readonly PersonaCastSwitch _castSwitch;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<PersonaCastSeedService> _logger;
    private readonly PersonaAvatarCopyService? _avatarCopies;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The persistence context (the request's unit of work).</param>
    /// <param name="exerciseContext">The server-resolved exercise scope, the only scope source.</param>
    /// <param name="exerciseFacts">The exercise's lifecycle status, organization and stored scenario instant.</param>
    /// <param name="createService">The persona create rules.</param>
    /// <param name="castSwitch">The AI-cast switch (#971) and its audit.</param>
    /// <param name="timeProvider">The server clock (the audit instant).</param>
    /// <param name="logger">Operational log. Never telemetry.</param>
    /// <param name="avatarCopies">
    /// The request's template-avatar copier (the same scoped instance the create service uses), whose copies a rolled-back
    /// seed deletes. When absent, no avatar is copied, so there is nothing to clean up.
    /// </param>
    public PersonaCastSeedService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ExerciseFactsReader exerciseFacts,
        PersonaCreateService createService,
        PersonaCastSwitch castSwitch,
        TimeProvider timeProvider,
        ILogger<PersonaCastSeedService> logger,
        PersonaAvatarCopyService? avatarCopies = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(exerciseFacts);
        ArgumentNullException.ThrowIfNull(createService);
        ArgumentNullException.ThrowIfNull(castSwitch);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(logger);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _exerciseFacts = exerciseFacts;
        _createService = createService;
        _castSwitch = castSwitch;
        _timeProvider = timeProvider;
        _logger = logger;
        _avatarCopies = avatarCopies;
    }

    /// <summary>What the seed does with a persona-create refusal for one template.</summary>
    internal enum SeedRefusal
    {
        /// <summary>The handle is taken (a race after the seed's own read): skip "already in this exercise".</summary>
        AlreadyInExercise,

        /// <summary>A value rule refused the template: skip "template could not be created".</summary>
        NotCreatable,

        /// <summary>Anything else (an unresolved scope, the org-isolation refusal of the template): roll the seed back.</summary>
        Fail,
    }

    /// <summary>
    /// Classifies a create refusal. The org-isolation refusal (<see cref="PersonaAdminMessages.TemplateNotFound"/>) is
    /// never a skip: it can only mean a scoping bug, so the seed fails closed.
    /// </summary>
    internal static SeedRefusal ClassifyRefusal(PersonaCreateResult? refusal) => refusal?.Outcome switch
    {
        PersonaCreateOutcome.Conflict => SeedRefusal.AlreadyInExercise,
        PersonaCreateOutcome.Invalid when !string.Equals(refusal.Error, PersonaAdminMessages.TemplateNotFound, StringComparison.Ordinal)
            => SeedRefusal.NotCreatable,
        _ => SeedRefusal.Fail,
    };

    /// <summary>Whether a cast may be seeded in an exercise in <paramref name="status"/> (build or staged).</summary>
    /// <param name="status">The stored lifecycle status (legacy literals accepted).</param>
    /// <returns><c>true</c> for build and staged.</returns>
    public static bool IsSeedingOpen(string? status) =>
        ExerciseLifecycleStates.TryParse(status, out var state)
        && state is ExerciseLifecycleStates.Build or ExerciseLifecycleStates.Staged;

    /// <summary>Seeds the caller's exercise with <paramref name="request"/>'s cast.</summary>
    /// <param name="request">The validated request.</param>
    /// <param name="staffUserId">The acting staff user (server-resolved; the creator and the audit actor).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status.</returns>
    /// <exception cref="ArgumentException"><paramref name="staffUserId"/> is <see cref="Guid.Empty"/>.</exception>
    public async Task<PersonaCastSeedResult> SeedAsync(
        PersonaCastSeedRequest request, Guid staffUserId, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (staffUserId == Guid.Empty)
        {
            throw new ArgumentException("A seed must record its staff user.", nameof(staffUserId));
        }

        // 1. Scope comes only from IExerciseContext (COR-001). Fail closed when it is unresolved.
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty
            || await _exerciseFacts.GetAsync(exerciseId, cancellationToken) is not { } facts)
        {
            return new PersonaCastSeedResult(PersonaCastSeedOutcome.ScopeUnresolved);
        }

        // 2. Build or staged only (Tom, decision 3).
        if (!IsSeedingOpen(facts.Status))
        {
            return new PersonaCastSeedResult(PersonaCastSeedOutcome.Conflict, Error: PersonaCastMessages.SeedLifecycleClosed);
        }

        // 3. The cast, in the exercise's organization (central filter + restated organization).
        var organizationId = facts.OrganizationId;
        var cast = await _dbContext.PersonaCasts
            .AsNoTracking()
            .FirstOrDefaultAsync(row => row.Id == request.CastId && row.OrganizationId == organizationId, cancellationToken);
        if (cast is null)
        {
            return new PersonaCastSeedResult(PersonaCastSeedOutcome.NotFound);
        }

        if (cast.ArchivedAt is not null)
        {
            return new PersonaCastSeedResult(PersonaCastSeedOutcome.Conflict, Error: PersonaCastMessages.SeedCastArchived);
        }

        var templates = await PersonaCastService.ReadMemberTemplatesAsync(_dbContext, organizationId, cast.Id, cancellationToken);

        // Every handle in the exercise, archived personas included (the scoped set; another exercise never counts).
        var taken = (await _dbContext.Personas
                .AsNoTracking()
                .Where(persona => persona.ExerciseId == exerciseId)
                .Select(persona => persona.Handle)
                .ToListAsync(cancellationToken))
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

        var created = new List<Persona>();
        var skipped = new List<PersonaCastSeedSkippedDto>();
        var copiesBefore = _avatarCopies?.ExerciseCopyBlobNames.Count ?? 0;

        await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);
        try
        {
            await WriteSeedAsync(
                request, staffUserId, exerciseId, organizationId, facts.StoredScenarioTime, cast.Id, templates, taken, created, skipped, cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }
        catch
        {
            // Roll back first, then delete the blobs of the avatars copied during this seed (their rows are gone with the
            // transaction). Best effort; the original exception is what the caller sees.
            await transaction.DisposeAsync();
            await DeleteCopiedBlobsAsync(copiesBefore);
            throw;
        }

        // After the commit only: a running loop (rare before live) admits the switched-on personas. Best effort: the
        // seed is committed, so a loop fault is logged and the answer is still 200.
        if (request.IncludeInAiCast)
        {
            ApplyLive(created, exerciseId);
        }

        LogCastSeeded(cast.Id, exerciseId, staffUserId, created.Count, skipped.Count);

        return new PersonaCastSeedResult(
            PersonaCastSeedOutcome.Seeded,
            new PersonaCastSeedResponseDto
            {
                Created = created.ConvertAll(persona => new PersonaCastSeedCreatedDto
                {
                    PersonaId = persona.Id.ToString(),
                    Handle = persona.Handle,
                    DisplayName = persona.DisplayName,
                }),
                Skipped = skipped,
            });
    }

    /// <summary>The seed's writes, inside the caller's open transaction (which commits or rolls them back).</summary>
    private async Task WriteSeedAsync(
        PersonaCastSeedRequest request,
        Guid staffUserId,
        Guid exerciseId,
        Guid organizationId,
        DateTimeOffset? storedScenarioTime,
        Guid castId,
        List<PersonaTemplate> templates,
        HashSet<string> taken,
        List<Persona> created,
        List<PersonaCastSeedSkippedDto> skipped,
        CancellationToken cancellationToken)
    {
        foreach (var template in templates)
        {
            if (template.ArchivedAt is not null)
            {
                skipped.Add(Skip(template, PersonaCastMessages.SkipTemplateArchived));
                continue;
            }

            if (taken.Contains(template.Handle))
            {
                skipped.Add(Skip(template, PersonaCastMessages.SkipAlreadyInExercise));
                continue;
            }

            var write = await _createService.CreateForSeedAsync(
                FromTemplate(template),
                staffUserId,
                PersonaCastSeeder.DeriveJoinedAt(template.PersonaType, template.Handle),
                cancellationToken);

            if (write.Persona is { } persona)
            {
                created.Add(persona);
                taken.Add(persona.Handle);
            }
            else
            {
                switch (ClassifyRefusal(write.Refusal))
                {
                    case SeedRefusal.AlreadyInExercise:
                        // A concurrent create took the handle after the read above: the same skip, never a failed seed.
                        skipped.Add(Skip(template, PersonaCastMessages.SkipAlreadyInExercise));
                        break;
                    case SeedRefusal.NotCreatable:
                        // The create rules refuse this template's values (e.g. authored before a rule tightened).
                        // Nothing was written for it (every 400 is decided before the avatar copy and the insert).
                        LogTemplateNotCreatable(template.Id, exerciseId, write.Refusal!.Error);
                        skipped.Add(Skip(template, PersonaCastMessages.SkipTemplateNotCreatable));
                        break;
                    default:
                        // An unresolved scope mid-seed, or the create service's org-isolation refusal of the template
                        // (a scoping bug, never a skip): the exception rolls the transaction back; nothing is created.
                        throw new InvalidOperationException(string.Create(
                            CultureInfo.InvariantCulture,
                            $"Template {template.Id} could not be seeded into exercise {exerciseId}: {write.Refusal?.Outcome} ({write.Refusal?.Error})."));
                }
            }
        }

        if (request.IncludeInAiCast)
        {
            var castExercise = new PersonaCastExercise(organizationId, storedScenarioTime);
            foreach (var persona in created.Where(persona => persona.ArchivedAt is null))
            {
                _castSwitch.Stage(persona, castable: true, PersonaCastSwitch.ReasonSeed, castExercise, staffUserId);
            }
        }

        _dbContext.OrgAuditEvents.Add(new OrgAuditEvent
        {
            Id = Guid.NewGuid(),
            OrganizationId = organizationId,
            Kind = AuditKind,
            Outcome = SuccessOutcome,
            ActorPersonId = staffUserId,
            SubjectPersonId = null,
            ExerciseId = exerciseId,
            Payload = string.Create(
                CultureInfo.InvariantCulture,
                $"{{\"castId\":\"{castId}\",\"created\":{created.Count},\"skipped\":{skipped.Count}}}"),
            OccurredAt = _timeProvider.GetUtcNow(),
        });

        await _dbContext.SaveChangesAsync(cancellationToken);
    }

    /// <summary>Puts each committed persona into the exercise's running loop; a fault is logged, never thrown.</summary>
    private void ApplyLive(List<Persona> created, Guid exerciseId)
    {
        try
        {
            foreach (var persona in created)
            {
                _castSwitch.ApplyLive(persona);
            }
        }
#pragma warning disable CA1031 // The seed is committed: a loop fault must not turn its 200 into a 500 (the next loop start heals).
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            LogLiveApplyFailed(ex, exerciseId, created.Count);
        }
#pragma warning restore CA1031
    }

    /// <summary>Deletes the blobs of the avatars copied since <paramref name="copiesBefore"/> (best effort).</summary>
    private async Task DeleteCopiedBlobsAsync(int copiesBefore)
    {
        if (_avatarCopies is null || _avatarCopies.ExerciseCopyBlobNames.Count <= copiesBefore)
        {
            return;
        }

        var orphans = _avatarCopies.ExerciseCopyBlobNames.Skip(copiesBefore).ToList();
        await _avatarCopies.DeleteExerciseCopyBlobsAsync(orphans);
    }

    /// <summary>The create request a template seeds: its fields, a snapshot (never live-linked), and its id.</summary>
    private static PersonaCreateRequest FromTemplate(PersonaTemplate template) => new()
    {
        DisplayName = template.DisplayName,
        Handle = template.Handle,
        PersonaType = template.PersonaType,
        AudienceBand = template.AudienceBand,
        Verified = template.Verified,
        TemplateId = template.Id,
        Bio = template.Bio,
        VoiceNotes = template.VoiceNotes,
        Backstory = template.Backstory,
    };

    private static PersonaCastSeedSkippedDto Skip(PersonaTemplate template, string reason) => new()
    {
        TemplateId = template.Id.ToString(),
        Handle = template.Handle,
        Reason = reason,
    };

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "Persona cast {CastId} seeded into exercise {ExerciseId} by staff user {StaffUserId}: {Created} created, {Skipped} skipped.")]
    private partial void LogCastSeeded(Guid castId, Guid exerciseId, Guid staffUserId, int created, int skipped);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Warning,
        Message = "Template {TemplateId} was skipped by a cast seed into exercise {ExerciseId}: the persona rules refused it ({Reason}).")]
    private partial void LogTemplateNotCreatable(Guid templateId, Guid exerciseId, string? reason);

    [LoggerMessage(
        EventId = 3,
        Level = LogLevel.Warning,
        Message = "A cast seed into exercise {ExerciseId} committed {Created} personas, but they could not be put into the running loop; the next loop start admits them.")]
    private partial void LogLiveApplyFailed(Exception exception, Guid exerciseId, int created);
}

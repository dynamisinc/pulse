namespace Pulse.WebApi.Features.Social.PersonaCasts;

using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social.PersonaAdmin;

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
/// failed insert back to its savepoint). An avatar copy failure is "no avatar", never a failed seed.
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

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The persistence context (the request's unit of work).</param>
    /// <param name="exerciseContext">The server-resolved exercise scope, the only scope source.</param>
    /// <param name="exerciseFacts">The exercise's lifecycle status, organization and stored scenario instant.</param>
    /// <param name="createService">The persona create rules.</param>
    /// <param name="castSwitch">The AI-cast switch (#971) and its audit.</param>
    /// <param name="timeProvider">The server clock (the audit instant).</param>
    /// <param name="logger">Operational log. Never telemetry.</param>
    public PersonaCastSeedService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ExerciseFactsReader exerciseFacts,
        PersonaCreateService createService,
        PersonaCastSwitch castSwitch,
        TimeProvider timeProvider,
        ILogger<PersonaCastSeedService> logger)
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
    }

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

        await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);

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
            else if (write.Refusal?.Outcome == PersonaCreateOutcome.Conflict)
            {
                // A concurrent create took the handle after the read above: the same skip, never a failed seed.
                skipped.Add(Skip(template, PersonaCastMessages.SkipAlreadyInExercise));
            }
            else
            {
                // A template is authored under the same rules as a persona, so any other refusal is unexpected: the
                // exception disposes the transaction uncommitted, and nothing is created.
                throw new InvalidOperationException(string.Create(
                    CultureInfo.InvariantCulture,
                    $"Template {template.Id} could not be seeded into exercise {exerciseId}: {write.Refusal?.Outcome}."));
            }
        }

        if (request.IncludeInAiCast)
        {
            var castExercise = new PersonaCastExercise(organizationId, facts.StoredScenarioTime);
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
                $"{{\"castId\":\"{cast.Id}\",\"created\":{created.Count},\"skipped\":{skipped.Count}}}"),
            OccurredAt = _timeProvider.GetUtcNow(),
        });

        await _dbContext.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        // After the commit only: a running loop (rare before live) admits the switched-on personas.
        if (request.IncludeInAiCast)
        {
            foreach (var persona in created)
            {
                _castSwitch.ApplyLive(persona);
            }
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
}

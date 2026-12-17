namespace Pulse.WebApi.Features.Social.PersonaAdmin;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social.PersonaLibrary;

/// <summary>What a persona archive / restore / save-to-library did (#53).</summary>
public enum PersonaLifecycleOutcome
{
    /// <summary>The persona was archived or restored (or already was). 200.</summary>
    Updated,

    /// <summary>The persona was saved to the library as a new template. 201.</summary>
    Saved,

    /// <summary>The persona cannot be saved as a template (no voice notes, or a template rule failed). 400.</summary>
    Invalid,

    /// <summary>No such persona in the caller's exercise (unknown and cross-exercise read the same). 404.</summary>
    NotFound,

    /// <summary>A participant's account cannot be archived, or the handle is taken in the library. 409.</summary>
    Conflict,

    /// <summary>The exercise scope is unresolved. 401.</summary>
    ScopeUnresolved,
}

/// <summary>The result of a <see cref="PersonaLifecycleService"/> call.</summary>
/// <param name="Outcome">What the call did.</param>
/// <param name="Persona">The persona's staff read-back (archive / restore).</param>
/// <param name="Template">The new template (save-to-library).</param>
/// <param name="Error">The 400 / 409 message.</param>
public sealed record PersonaLifecycleResult(
    PersonaLifecycleOutcome Outcome,
    StaffPersonaResponseDto? Persona = null,
    PersonaTemplateDto? Template = null,
    string? Error = null);

/// <summary>
/// Persona archive, restore and save-to-library (persona-management 01, #53). Scoped, matching the
/// <see cref="PulseDbContext"/> unit of work.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (COR-001).</b> The exercise comes only from <see cref="IExerciseContext"/>; the persona is resolved
/// through the exercise-scoped set with the exercise restated, so another exercise's persona is the bare 404.
/// </para>
/// <para>
/// <b>Archive (soft, restorable, XC-010).</b> Sets <see cref="Persona.ArchivedAt"/>; refused (409) while an active
/// participant enrollment names the persona. Nothing else changes: the persona keeps its handle and every reference,
/// stays in the participant projection, and leaves the staff list's default view. If the exercise's reaction loop is
/// running, the persona is also withdrawn from its live cast (<see cref="ReactionLoopRegistration.ExcludePersona"/>),
/// so the engine never voices an archived persona; restore re-admits it. Both are idempotent.
/// </para>
/// <para>
/// <b>Save to library.</b> Builds a <see cref="PersonaTemplateInput"/> from the persona's own fields and hands it to
/// <see cref="PersonaTemplateService.CreateAsync"/> in the caller's organization, so the template rules (and the
/// library's 409) are the library's own. The persona is not changed or linked.
/// </para>
/// <para>
/// <b>No telemetry.</b> The console emits one <c>steering_action</c> per action (<c>persona_archive</c>,
/// <c>persona_restore</c>, <c>persona_save_template</c>); a server event would double-count. Log lines carry ids only.
/// </para>
/// </remarks>
public sealed partial class PersonaLifecycleService
{
    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly PersonaReadService _personaReadService;
    private readonly PersonaTemplateService _templateService;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<PersonaLifecycleService> _logger;
    private readonly IReactionLoopRegistry? _loops;
    private readonly PersonaAvatarCopyService? _avatarCopies;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The persistence context.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope.</param>
    /// <param name="personaReadService">The signed staff read-back.</param>
    /// <param name="templateService">The library (save-to-library).</param>
    /// <param name="timeProvider">The server clock (the archive instant).</param>
    /// <param name="logger">Operational log.</param>
    /// <param name="loops">The running reaction loops, when the engine runtime is registered (optional).</param>
    /// <param name="avatarCopies">
    /// Copies the persona's avatar into the organization's media on save-to-library (persona-management 05, #57; optional:
    /// when absent, the template is saved without an avatar).
    /// </param>
    public PersonaLifecycleService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        PersonaReadService personaReadService,
        PersonaTemplateService templateService,
        TimeProvider timeProvider,
        ILogger<PersonaLifecycleService> logger,
        IReactionLoopRegistry? loops = null,
        PersonaAvatarCopyService? avatarCopies = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(personaReadService);
        ArgumentNullException.ThrowIfNull(templateService);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(logger);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _personaReadService = personaReadService;
        _templateService = templateService;
        _timeProvider = timeProvider;
        _logger = logger;
        _loops = loops;
        _avatarCopies = avatarCopies;
    }

    /// <summary>Archives a persona in the caller's exercise.</summary>
    /// <remarks>
    /// The participant-bound guard has two halves. Here, archive refuses a persona that an active participant or PIO
    /// enrollment holds (409). On the other side, every bind path (roster rows, <c>bind-participant-persona</c>,
    /// <c>bootstrap-exercise</c>) refuses an archived persona. Neither half takes a lock, so one tiny window remains: an
    /// archive and a bind of the same persona that both read before either commits can both succeed. The result is a
    /// participant bound to an archived persona. That participant still posts normally (archive only hides the persona
    /// from staff lists, MSEL import and the engine cast), and restoring the persona clears the state.
    /// </remarks>
    /// <param name="personaId">The persona.</param>
    /// <param name="staffUserId">The acting staff user (log line only).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Updated, NotFound, Conflict or ScopeUnresolved.</returns>
    public async Task<PersonaLifecycleResult> ArchiveAsync(
        Guid personaId, Guid? staffUserId, CancellationToken cancellationToken = default)
    {
        if (ResolveScope() is not { } exerciseId)
        {
            return new PersonaLifecycleResult(PersonaLifecycleOutcome.ScopeUnresolved);
        }

        var persona = await FindAsync(exerciseId, personaId, cancellationToken);
        if (persona is null)
        {
            return new PersonaLifecycleResult(PersonaLifecycleOutcome.NotFound);
        }

        if (persona.ArchivedAt is null)
        {
            if (await PersonaAdminQueries.IsParticipantBoundAsync(_dbContext, exerciseId, personaId, cancellationToken))
            {
                return new PersonaLifecycleResult(
                    PersonaLifecycleOutcome.Conflict, Error: PersonaAdminMessages.ArchiveParticipantBound);
            }

            persona.ArchivedAt = _timeProvider.GetUtcNow();
            await _dbContext.SaveChangesAsync(cancellationToken);
            LogPersonaLifecycle("archived", personaId, exerciseId, staffUserId);
        }

        // After the commit (and on an idempotent repeat): withdraw it from a running loop's cast.
        LiveLoop(exerciseId)?.ExcludePersona(personaId);
        return await ReadBackAsync(personaId, cancellationToken);
    }

    /// <summary>Restores an archived persona in the caller's exercise.</summary>
    /// <param name="personaId">The persona.</param>
    /// <param name="staffUserId">The acting staff user (log line only).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Updated, NotFound or ScopeUnresolved.</returns>
    public async Task<PersonaLifecycleResult> RestoreAsync(
        Guid personaId, Guid? staffUserId, CancellationToken cancellationToken = default)
    {
        if (ResolveScope() is not { } exerciseId)
        {
            return new PersonaLifecycleResult(PersonaLifecycleOutcome.ScopeUnresolved);
        }

        var persona = await FindAsync(exerciseId, personaId, cancellationToken);
        if (persona is null)
        {
            return new PersonaLifecycleResult(PersonaLifecycleOutcome.NotFound);
        }

        if (persona.ArchivedAt is not null)
        {
            persona.ArchivedAt = null;
            await _dbContext.SaveChangesAsync(cancellationToken);
            LogPersonaLifecycle("restored", personaId, exerciseId, staffUserId);
        }

        // Re-admits it to a running loop's cast only if it was part of that cast (a persona the seed never cast stays out).
        LiveLoop(exerciseId)?.IncludePersona(personaId);
        return await ReadBackAsync(personaId, cancellationToken);
    }

    /// <summary>
    /// Saves a persona of the caller's exercise to the caller's organization library as a new template. The caller has
    /// already passed the persona gates and the template write gate.
    /// </summary>
    /// <param name="personaId">The persona.</param>
    /// <param name="caller">The library caller (organization and creator), server-resolved.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Saved, Invalid, NotFound, Conflict or ScopeUnresolved.</returns>
    public async Task<PersonaLifecycleResult> SaveToLibraryAsync(
        Guid personaId, PersonaLibraryCaller caller, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(caller);

        if (ResolveScope() is not { } exerciseId)
        {
            return new PersonaLifecycleResult(PersonaLifecycleOutcome.ScopeUnresolved);
        }

        var persona = await _dbContext.Personas
            .AsNoTracking()
            .FirstOrDefaultAsync(candidate => candidate.Id == personaId && candidate.ExerciseId == exerciseId, cancellationToken);
        if (persona is null)
        {
            return new PersonaLifecycleResult(PersonaLifecycleOutcome.NotFound);
        }

        if (string.IsNullOrWhiteSpace(persona.VoiceNotes))
        {
            return new PersonaLifecycleResult(
                PersonaLifecycleOutcome.Invalid, Error: PersonaAdminMessages.SaveToLibraryNeedsVoiceNotes);
        }

        // A seeded or legacy persona may carry a handle or type the library refuses. Say so plainly here, rather than
        // passing on a field error about a "handle" the caller never sent.
        if (!PersonaHandleRule.TryNormalize(persona.Handle, out _, out _))
        {
            return new PersonaLifecycleResult(
                PersonaLifecycleOutcome.Invalid, Error: PersonaAdminMessages.SaveToLibraryHandleUnfit(persona.Handle.TrimStart('@')));
        }

        if (!PersonaCastSeeder.IsKnownPersonaType(persona.PersonaType) || !PersonaTypeDefaults.TryGet(persona.PersonaType, out _))
        {
            return new PersonaLifecycleResult(PersonaLifecycleOutcome.Invalid, Error: PersonaAdminMessages.SaveToLibraryTypeUnfit);
        }

        var input = new PersonaTemplateInput
        {
            DisplayName = persona.DisplayName,
            Handle = persona.Handle,
            PersonaType = persona.PersonaType,
            AudienceBand = persona.AudienceBand,
            Verified = persona.Verified,
            Bio = persona.Bio,
            VoiceNotes = persona.VoiceNotes,
            Backstory = persona.Backstory,
        };

        // Every check that does not need the avatar runs BEFORE the copy, so a 400 or a double-click 409 leaves no orphan
        // image in organization media. (Gap: a concurrent save that wins the handle between here and the insert still
        // gets its 409 from the unique index, after the copy; that orphan is accepted.)
        if (await _templateService.PrecheckCreateAsync(caller, input, cancellationToken) is { } refused)
        {
            return ToLifecycleFailure(refused);
        }

        // #57: the persona's avatar, if any, is COPIED into the organization's media and becomes the template's avatar. A
        // source that cannot be read gives a template without an avatar (the copier logs a warning). No rate limiter on
        // the copy (decision): it happens at most once per save, and the save is itself a gated staff write.
        Guid? templateAvatarId = null;
        if (persona.AvatarMediaId is { } avatarMediaId && _avatarCopies is not null)
        {
            templateAvatarId = await _avatarCopies.CopyExerciseImageToOrganizationAsync(
                exerciseId, avatarMediaId, caller, cancellationToken);
        }

        var result = await _templateService.CreateAsync(
            caller,
            input with { AvatarOrganizationMediaId = templateAvatarId },
            cancellationToken);

        return result.Outcome == PersonaTemplateOutcome.Created
            ? LogSaved(result.Template!, personaId, exerciseId, caller.StaffUserId)
            : ToLifecycleFailure(result);
    }

    private static PersonaLifecycleResult ToLifecycleFailure(PersonaTemplateResult result) =>
        result.Outcome == PersonaTemplateOutcome.Conflict
            ? new PersonaLifecycleResult(PersonaLifecycleOutcome.Conflict, Error: result.Error)
            : new PersonaLifecycleResult(PersonaLifecycleOutcome.Invalid, Error: result.Error);

    private PersonaLifecycleResult LogSaved(PersonaTemplateDto template, Guid personaId, Guid exerciseId, Guid staffUserId)
    {
        LogPersonaSavedToLibrary(personaId, exerciseId, template.Id, staffUserId);
        return new PersonaLifecycleResult(PersonaLifecycleOutcome.Saved, Template: template);
    }

    private Guid? ResolveScope() =>
        _exerciseContext.CurrentExerciseId is { } scope && scope != Guid.Empty ? scope : null;

    private Task<Persona?> FindAsync(Guid exerciseId, Guid personaId, CancellationToken cancellationToken) =>
        _dbContext.Personas.FirstOrDefaultAsync(
            candidate => candidate.Id == personaId && candidate.ExerciseId == exerciseId, cancellationToken);

    private ReactionLoopRegistration? LiveLoop(Guid exerciseId) =>
        _loops?.Active.FirstOrDefault(loop => loop.ExerciseId == exerciseId);

    private async Task<PersonaLifecycleResult> ReadBackAsync(Guid personaId, CancellationToken cancellationToken)
    {
        var persona = await _personaReadService.GetStaffPersonaAsync(personaId, cancellationToken);
        return persona is null
            ? new PersonaLifecycleResult(PersonaLifecycleOutcome.NotFound)
            : new PersonaLifecycleResult(PersonaLifecycleOutcome.Updated, Persona: persona);
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "Persona {PersonaId} {Action} in exercise {ExerciseId} by staff user {StaffUserId}.")]
    private partial void LogPersonaLifecycle(string action, Guid personaId, Guid exerciseId, Guid? staffUserId);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Information,
        Message = "Persona {PersonaId} in exercise {ExerciseId} saved to the library as template {TemplateId} by staff user {StaffUserId}.")]
    private partial void LogPersonaSavedToLibrary(Guid personaId, Guid exerciseId, string templateId, Guid staffUserId);
}

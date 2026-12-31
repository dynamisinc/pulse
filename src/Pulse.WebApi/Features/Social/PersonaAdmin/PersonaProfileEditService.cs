namespace Pulse.WebApi.Features.Social.PersonaAdmin;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// Applies a validated persona profile merge-patch in the caller's exercise (demo-polish PE-BE, story 21;
/// COR-020, COR-022 edit-only, COR-024, XC-001, XC-002). Scoped lifetime, matching the
/// <see cref="PulseDbContext"/> unit of work.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (COR-001, DP-16).</b> The exercise comes only from <see cref="IExerciseContext"/>. The persona and
/// every media id are resolved through the exercise-scoped <see cref="PulseDbContext.Personas"/> and
/// <see cref="PulseDbContext.MediaAssets"/> sets, with the exercise restated in the predicate as defense in
/// depth (the same pattern as <c>PostIngestService</c>'s media lookup). Another exercise's persona is therefore
/// <see cref="PersonaProfileEditOutcome.NotFound"/>, exactly like an unknown id; another exercise's media id is
/// <see cref="PersonaProfileEditOutcome.Invalid"/> with exactly the text of an unknown id. In both cases nothing
/// is written. The single-column <c>AvatarMediaId</c>/<c>BannerMediaId</c> foreign keys cannot stop a
/// cross-exercise reference on their own, so this check is the guarantee (DP-16).
/// </para>
/// <para>
/// <b>One write.</b> The persona is loaded tracked, the present fields are applied, and ONE
/// <c>SaveChangesAsync</c> persists them (the scope write-guard runs there). <c>Kind</c>, <c>PersonaType</c> and
/// <c>ExerciseId</c> are never assigned. <c>Handle</c> is assigned only for a staff-created, unused persona
/// (persona-management 03); a unique-index violation on that save (a concurrent write took the handle) is a 409.
/// Clearing an avatar or banner only nulls the reference: the <c>MediaAsset</c> row and its blob stay (XC-010,
/// nothing is hard-deleted).
/// </para>
/// <para>
/// <b>Handle edit: the accepted race (persona-management 03).</b> The "unused" check
/// (<see cref="PersonaAdminQueries.IsPersonaUsedAsync"/>) and the save are NOT atomic, and no transaction is taken
/// on purpose. A post, reaction or other reference committing in between is harmless: every one of those rows
/// references the persona by ID, never by handle, so it stays correct after the rename and simply shows the new
/// handle. A staff-created persona is never cast (<c>Castable = false</c>), so no handle-keyed engine row (cast or
/// storyline entry) can exist for it either. The only handle-keyed constraint, the per-exercise unique index, is
/// enforced by the database at the save and its violation maps to the same 409.
/// </para>
/// <para>
/// <b>Read-back.</b> The response is BP's <see cref="PersonaReadService.GetStaffPersonaAsync"/>, so it carries the
/// same signed <c>avatarUrl</c>/<c>bannerUrl</c> as <c>GET /api/personas</c>, and the same degradation: a signing
/// failure omits the URLs instead of failing the request.
/// </para>
/// <para>
/// <b>No telemetry (DP-9).</b> The console emits the one <c>steering_action</c> (<c>persona_edit</c>) event; a
/// server event would double-count it. The service writes an operational log line (who edited which persona,
/// and which field NAMES), which is not an XC-004 event. Field values are never logged.
/// </para>
/// </remarks>
public sealed partial class PersonaProfileEditService
{
    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly PersonaReadService _personaReadService;
    private readonly ILogger<PersonaProfileEditService> _logger;
    private readonly PersonaCastSwitch _castSwitch;

    /// <summary>Creates the service over its persistence, scope, read-back and logging collaborators.</summary>
    /// <param name="dbContext">The persistence context. Its central exercise filter scopes every read.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope (COR-001), the only scope source.</param>
    /// <param name="personaReadService">BP's persona read, used for the signed staff read-back.</param>
    /// <param name="logger">Operational log (the edit record). Never telemetry.</param>
    /// <param name="castSwitch">Re-admits a castable persona to the live cast under its new handle (#971).</param>
    public PersonaProfileEditService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        PersonaReadService personaReadService,
        ILogger<PersonaProfileEditService> logger,
        PersonaCastSwitch castSwitch)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(personaReadService);
        ArgumentNullException.ThrowIfNull(logger);
        ArgumentNullException.ThrowIfNull(castSwitch);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _personaReadService = personaReadService;
        _logger = logger;
        _castSwitch = castSwitch;
    }

    /// <summary>
    /// Applies <paramref name="patch"/> to <paramref name="personaId"/> in the caller's exercise and reads the
    /// persona back in the staff shape.
    /// </summary>
    /// <param name="personaId">The persona to edit. Resolved only through the exercise-scoped persona set.</param>
    /// <param name="patch">The validated merge-patch (<see cref="PersonaProfilePatchParser"/>).</param>
    /// <param name="staffUserId">The acting staff user, from the server-resolved session. Used only in the log line.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to an HTTP status.</returns>
    public async Task<PersonaProfileEditResult> EditAsync(
        Guid personaId,
        PersonaProfilePatch patch,
        Guid? staffUserId,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(patch);

        // 1. Scope comes only from IExerciseContext (COR-001). Fail closed when it is unresolved.
        var scope = _exerciseContext.CurrentExerciseId;
        if (scope is null || scope.Value == Guid.Empty)
        {
            return PersonaProfileEditResult.ScopeUnresolved();
        }

        var exerciseId = scope.Value;

        // 2. The persona, through the scoped set. Another exercise's id does not match under the central filter (and
        //    the restated ExerciseId predicate), so it is indistinguishable from an unknown id.
        var persona = await _dbContext.Personas
            .FirstOrDefaultAsync(candidate => candidate.Id == personaId && candidate.ExerciseId == exerciseId, cancellationToken);
        if (persona is null)
        {
            return PersonaProfileEditResult.NotFound();
        }

        // 3. Every media id must name an IMAGE in this exercise (DP-16). One scoped query for both.
        var mediaError = await ValidateMediaAsync(patch, exerciseId, cancellationToken);
        if (mediaError is not null)
        {
            return PersonaProfileEditResult.Invalid(mediaError);
        }

        // 4. The imitated persona (DF-49, story 33) must be another, verified persona in this exercise, and only a
        //    persona that is unverified after the patch may name one.
        var imitatesError = await ValidateImitatesAsync(persona, patch, exerciseId, cancellationToken);
        if (imitatesError is not null)
        {
            return PersonaProfileEditResult.Invalid(imitatesError);
        }

        // 5. A handle change (persona-management 03, decision 4): only a staff-created, unused persona, and only to a
        //    handle no other persona in this exercise holds. Re-sending the current handle exactly is not a change.
        var handleConflict = await CheckHandleChangeAsync(persona, patch, exerciseId, cancellationToken);
        if (handleConflict is not null)
        {
            return PersonaProfileEditResult.Conflict(handleConflict);
        }

        // 5b. The type and audience size decide how the account reads, so they are fixed once it has been seen (#1122).
        if (ChangesType(persona, patch)
            && await PersonaAdminQueries.IsPersonaUsedAsync(_dbContext, exerciseId, persona.Id, cancellationToken))
        {
            return PersonaProfileEditResult.Conflict(PersonaAdminMessages.TypeLocked);
        }

        // 6. Apply the present fields and persist them in one unit of work. An empty patch writes nothing.
        var previousHandle = persona.Handle;
        var previousType = persona.PersonaType;
        patch.ApplyTo(persona);
        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException ex) when (PersonaAdminQueries.IsHandleUniqueViolation(ex) && patch.Handle.IsPresent)
        {
            // A concurrent write took the handle between the check and the save: the same 409, never a 500.
            return PersonaProfileEditResult.Conflict(PersonaAdminMessages.HandleTaken(patch.Handle.Value));
        }

        var fields = patch.PresentFieldNames;
        if (fields.Count > 0)
        {
            LogPersonaEdited(exerciseId, personaId, staffUserId, fields);
        }

        // persona-management 07 (#971): the live cast is keyed by handle, so a castable persona whose handle changed is
        // re-admitted under the new one (after the commit). Only an unused persona can change its handle, so it is
        // never participant-bound here.
        // The type steers which chatter it joins, so a changed type is re-admitted too (#1122).
        if (persona.Castable
            && (!string.Equals(previousHandle, persona.Handle, StringComparison.Ordinal)
                || !string.Equals(previousType, persona.PersonaType, StringComparison.Ordinal)))
        {
            _castSwitch.ApplyLive(persona);
        }

        // 7. The signed staff read-back (BP). It cannot miss — nothing deletes a persona — but never answer 200
        //    without a body: report it as not found instead.
        var updated = await _personaReadService.GetStaffPersonaAsync(personaId, cancellationToken);
        return updated is null ? PersonaProfileEditResult.NotFound() : PersonaProfileEditResult.Updated(updated);
    }

    /// <summary>
    /// Whether <paramref name="personaId"/> has been used in the caller's exercise, so the edit dialog can show the type
    /// and audience size read-only (#1122).
    /// </summary>
    /// <param name="personaId">The persona. Resolved only through the exercise-scoped persona set.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><c>null</c> when no such persona is in scope (or the scope is unresolved).</returns>
    public async Task<bool?> IsUsedAsync(Guid personaId, CancellationToken cancellationToken = default)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return null;
        }

        return await _dbContext.Personas.AnyAsync(p => p.Id == personaId && p.ExerciseId == exerciseId, cancellationToken)
            ? await PersonaAdminQueries.IsPersonaUsedAsync(_dbContext, exerciseId, personaId, cancellationToken)
            : null;
    }

    private static bool ChangesType(Persona persona, PersonaProfilePatch patch) =>
        (patch.PersonaType.IsPresent && !string.Equals(patch.PersonaType.Value, persona.PersonaType, StringComparison.Ordinal))
        || (patch.AudienceBand.IsPresent && !string.Equals(patch.AudienceBand.Value, persona.AudienceBand, StringComparison.Ordinal));

    /// <summary>
    /// Checks that each media id the patch SETS names an image asset in <paramref name="exerciseId"/>. A present
    /// <c>null</c> (clear) needs no check.
    /// </summary>
    /// <param name="patch">The patch.</param>
    /// <param name="exerciseId">The resolved exercise scope.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The 400 message for the first id that does not resolve, or <c>null</c> when all resolve.</returns>
    private async Task<string?> ValidateMediaAsync(
        PersonaProfilePatch patch, Guid exerciseId, CancellationToken cancellationToken)
    {
        var avatarId = patch.AvatarMediaId.IsPresent ? patch.AvatarMediaId.Value : null;
        var bannerId = patch.BannerMediaId.IsPresent ? patch.BannerMediaId.Value : null;
        var requested = new[] { avatarId, bannerId }.OfType<Guid>().Distinct().ToArray();
        if (requested.Length == 0)
        {
            return null;
        }

        // Scoped set + restated ExerciseId (defense in depth, DP-16): another exercise's asset is invisible here,
        // exactly like an unknown id. A video in this exercise is excluded by the Kind predicate, with the same text.
        var images = await _dbContext.MediaAssets
            .AsNoTracking()
            .Where(asset => requested.Contains(asset.Id) && asset.ExerciseId == exerciseId && asset.Kind == MediaKinds.Image)
            .Select(asset => asset.Id)
            .ToListAsync(cancellationToken);

        if (avatarId is { } avatar && !images.Contains(avatar))
        {
            return PersonaAdminMessages.AvatarMediaNotFound;
        }

        if (bannerId is { } banner && !images.Contains(banner))
        {
            return PersonaAdminMessages.BannerMediaNotFound;
        }

        return null;
    }

    /// <summary>
    /// Checks the <c>imitatesPersonaId</c> a patch SETS (DF-49, story 33): it must not be the persona itself, must
    /// resolve through the exercise-scoped persona set (another exercise's persona reads exactly like an unknown id),
    /// must be verified, and the edited persona must be unverified once the patch is applied. A present <c>null</c>
    /// (clear) needs no check, and neither does a patch that only makes the persona verified while an older value is
    /// stored: the value is kept and the report skips the pair.
    /// </summary>
    /// <param name="persona">The tracked persona being edited (before the patch is applied).</param>
    /// <param name="patch">The patch.</param>
    /// <param name="exerciseId">The resolved exercise scope.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The 400 message, or <c>null</c> when the value is acceptable.</returns>
    private async Task<string?> ValidateImitatesAsync(
        Persona persona, PersonaProfilePatch patch, Guid exerciseId, CancellationToken cancellationToken)
    {
        if (!patch.ImitatesPersonaId.IsPresent || patch.ImitatesPersonaId.Value is not { } targetId)
        {
            return null;
        }

        if (targetId == persona.Id)
        {
            return PersonaAdminMessages.ImitatesSelf;
        }

        // Scoped set + restated ExerciseId (defense in depth, COR-001): another exercise's persona is invisible here.
        var target = await _dbContext.Personas
            .AsNoTracking()
            .Where(candidate => candidate.Id == targetId && candidate.ExerciseId == exerciseId)
            .Select(candidate => new { candidate.Verified })
            .FirstOrDefaultAsync(cancellationToken);
        if (target is null)
        {
            return PersonaAdminMessages.ImitatesNotFound;
        }

        if (!target.Verified)
        {
            return PersonaAdminMessages.ImitatesNotVerified;
        }

        var verifiedAfterPatch = patch.Verified.IsPresent ? patch.Verified.Value : persona.Verified;
        return verifiedAfterPatch ? PersonaAdminMessages.ImitatesRequiresUnverified : null;
    }

    /// <summary>
    /// Decides whether the patch's <c>handle</c> may be applied (persona-management 03, decision 4): absent, or equal
    /// (ordinal) to the stored handle, is no change. Otherwise the persona must be staff-created
    /// (<see cref="Persona.CreatedByStaffUserId"/> set) and unused (<see cref="PersonaAdminQueries.IsPersonaUsedAsync"/>),
    /// and no OTHER persona in the exercise may hold the new handle (case-insensitively; its own handle in another
    /// case is allowed).
    /// </summary>
    /// <param name="persona">The tracked persona being edited (before the patch is applied).</param>
    /// <param name="patch">The patch.</param>
    /// <param name="exerciseId">The resolved exercise scope.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The 409 message, or <c>null</c> when the handle may be applied (or is not changing).</returns>
    private async Task<string?> CheckHandleChangeAsync(
        Persona persona, PersonaProfilePatch patch, Guid exerciseId, CancellationToken cancellationToken)
    {
        if (!patch.Handle.IsPresent || string.Equals(patch.Handle.Value, persona.Handle, StringComparison.Ordinal))
        {
            return null;
        }

        if (persona.CreatedByStaffUserId is null
            || await PersonaAdminQueries.IsPersonaUsedAsync(_dbContext, exerciseId, persona.Id, cancellationToken))
        {
            return PersonaAdminMessages.HandleLocked;
        }

        return await PersonaAdminQueries.IsHandleTakenAsync(_dbContext, exerciseId, patch.Handle.Value, persona.Id, cancellationToken)
            ? PersonaAdminMessages.HandleTaken(patch.Handle.Value)
            : null;
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "Persona {PersonaId} profile edited in exercise {ExerciseId} by staff user {StaffUserId} (fields {Fields}).")]
    private partial void LogPersonaEdited(Guid exerciseId, Guid personaId, Guid? staffUserId, IReadOnlyList<string> fields);
}

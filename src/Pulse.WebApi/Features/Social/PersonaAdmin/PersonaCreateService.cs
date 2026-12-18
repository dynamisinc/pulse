namespace Pulse.WebApi.Features.Social.PersonaAdmin;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social.PersonaLibrary;

/// <summary>
/// Creates a persona in the caller's exercise mid-exercise (persona-management 03, #55; COR-022). Scoped lifetime,
/// matching the <see cref="PulseDbContext"/> unit of work. Called by <c>POST /api/staff/personas</c> and, later, by
/// in-process callers such as the content-pack applier (ADMIN-IDENTITY-MODEL §6.1), which is why the rules live here
/// and not in the endpoint.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (COR-001, DP-16).</b> The exercise comes only from <see cref="IExerciseContext"/>; the request type has
/// no exercise field. The avatar id is resolved through the exercise-scoped <c>MediaAssets</c> set with the exercise
/// restated, so another exercise's image is refused with exactly the text of an unknown id. Handle uniqueness is
/// checked through the scoped <c>Personas</c> set, so the same handle in ANOTHER exercise is free (per-exercise
/// uniqueness, docs/01 §7 Q3).
/// </para>
/// <para>
/// <b>What is written.</b> <c>Kind</c> derived from the type (<see cref="PersonaTypeDefaults"/>), the band (or the
/// type's default) with <see cref="PersonaCastSeeder.DeriveAudienceMagnitude"/>, <c>Castable = false</c> written
/// explicitly (a staff-created persona is never in the AI cast; the column's sentinel is <c>true</c>, so
/// <c>false</c> always reaches the INSERT), the fixed pre-exercise <see cref="Persona.DefaultJoinedAt"/> (the cast
/// seed, #54, passes a derived one through <see cref="CreateForSeedAsync"/>; never the wall clock, COR-053), no location or banner, and <see cref="Persona.CreatedByStaffUserId"/>. Since
/// persona-management 01 (#53) the request may also carry a <c>templateId</c> (recorded as
/// <see cref="Persona.PersonaTemplateId"/> after it resolves in the caller's organization), a bio, voice notes and a
/// backstory: the persona stores the REQUEST's values, a snapshot of what the client pre-filled from the template,
/// never a live link.
/// </para>
/// <para>
/// <b>Handle races.</b> The pre-write check answers 409 for the common case; two creates racing for one handle are
/// settled by <c>IX_Personas_ExerciseId_Handle</c>, whose violation is mapped to the same 409, never a 500.
/// </para>
/// <para>
/// <b>No telemetry (DP-9).</b> The console emits <c>steering_action</c> (<c>persona_create</c>). The service writes an
/// operational log line with ids only.
/// </para>
/// </remarks>
public sealed partial class PersonaCreateService
{
    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly IOrganizationContext _organizationContext;
    private readonly PersonaReadService _personaReadService;
    private readonly ILogger<PersonaCreateService> _logger;
    private readonly PersonaAvatarCopyService? _avatarCopies;

    /// <summary>Creates the service over its persistence, scope, read-back and logging collaborators.</summary>
    /// <param name="dbContext">The persistence context. Its central exercise filter scopes every read.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope (COR-001), the only scope source.</param>
    /// <param name="organizationContext">
    /// The server-resolved customer tenant (COR-010), the only source of the organization a <c>templateId</c> must belong
    /// to (#53).
    /// </param>
    /// <param name="personaReadService">BP's persona read, used for the signed staff read-back.</param>
    /// <param name="logger">Operational log (the create record). Never telemetry.</param>
    /// <param name="avatarCopies">
    /// Copies a template's avatar into the exercise's media when a persona is created from a template with no avatar of
    /// its own (persona-management 05, #57). Registered in the host; when absent, no avatar is copied.
    /// </param>
    public PersonaCreateService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        IOrganizationContext organizationContext,
        PersonaReadService personaReadService,
        ILogger<PersonaCreateService> logger,
        PersonaAvatarCopyService? avatarCopies = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(organizationContext);
        ArgumentNullException.ThrowIfNull(personaReadService);
        ArgumentNullException.ThrowIfNull(logger);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _organizationContext = organizationContext;
        _personaReadService = personaReadService;
        _logger = logger;
        _avatarCopies = avatarCopies;
    }

    /// <summary>
    /// Validates <paramref name="request"/>, writes the persona in the caller's exercise and reads it back in the staff
    /// shape.
    /// </summary>
    /// <param name="request">The persona to create. Re-normalized here, whoever built it.</param>
    /// <param name="staffUserId">
    /// The creating staff user, from the server-resolved session (stored and logged). Required: every staff-created
    /// persona records its creator, which is also what makes its handle correctable until first use. The endpoint
    /// answers 401 before calling when the session carries none.
    /// </param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to an HTTP status.</returns>
    /// <exception cref="ArgumentException"><paramref name="staffUserId"/> is <see cref="Guid.Empty"/>.</exception>
    public async Task<PersonaCreateResult> CreateAsync(
        PersonaCreateRequest request,
        Guid staffUserId,
        CancellationToken cancellationToken = default)
    {
        var written = await WriteAsync(request, staffUserId, joinedAt: null, cancellationToken);
        if (written.Refusal is { } refusal)
        {
            return refusal;
        }

        // 6. The signed staff read-back (BP). It cannot miss — the row was just written in this scope — but never
        //    answer 201 without a body.
        var created = await _personaReadService.GetStaffPersonaAsync(written.Persona!.Id, cancellationToken);
        return created is null
            ? throw new InvalidOperationException("The persona just created could not be read back in its own exercise.")
            : PersonaCreateResult.Created(created);
    }

    /// <summary>
    /// The cast seed's door into the create rules (persona-management 02, #54): every rule and write of
    /// <see cref="CreateAsync"/>, except that the persona's join instant is <paramref name="joinedAt"/> (the seed's
    /// derived, backdated <see cref="PersonaCastSeeder.DeriveJoinedAt"/>) instead of <see cref="Persona.DefaultJoinedAt"/>,
    /// and there is no signed read-back. The public create route never reaches this overload.
    /// </summary>
    /// <param name="request">The persona to create.</param>
    /// <param name="staffUserId">The creating staff user (server-resolved).</param>
    /// <param name="joinedAt">The persona's scenario join instant.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The refusal, or the tracked persona row just saved.</returns>
    internal Task<PersonaSeedWrite> CreateForSeedAsync(
        PersonaCreateRequest request,
        Guid staffUserId,
        DateTimeOffset joinedAt,
        CancellationToken cancellationToken = default) =>
        WriteAsync(request, staffUserId, joinedAt, cancellationToken);

    private async Task<PersonaSeedWrite> WriteAsync(
        PersonaCreateRequest request,
        Guid staffUserId,
        DateTimeOffset? joinedAt,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (staffUserId == Guid.Empty)
        {
            throw new ArgumentException("A staff-created persona must record its creator.", nameof(staffUserId));
        }

        // 1. Scope comes only from IExerciseContext (COR-001). Fail closed when it is unresolved.
        var scope = _exerciseContext.CurrentExerciseId;
        if (scope is null || scope.Value == Guid.Empty)
        {
            return new PersonaSeedWrite(PersonaCreateResult.ScopeUnresolved(), null);
        }

        var exerciseId = scope.Value;

        // 2. Every value rule that needs no database (idempotent on a parser-built request).
        if (!request.TryNormalize(out var normalized, out var kind, out var error))
        {
            return new PersonaSeedWrite(PersonaCreateResult.Invalid(error), null);
        }

        // 3. The avatar must name an IMAGE in this exercise (DP-16).
        if (normalized.AvatarMediaId is { } avatarId
            && !await PersonaAdminQueries.IsImageInExerciseAsync(_dbContext, exerciseId, avatarId, cancellationToken))
        {
            return new PersonaSeedWrite(PersonaCreateResult.Invalid(PersonaAdminMessages.AvatarMediaNotFound), null);
        }

        // 3b. A templateId (#53) must name a template of the caller's organization: the central org filter AND the
        //     restated OrganizationId. Another organization's id, an unknown id and an unresolved tenant all read the
        //     same (400, one text), so nothing about another customer's library is disclosed.
        if (normalized.TemplateId is { } templateId && !await IsTemplateInOrganizationAsync(templateId, cancellationToken))
        {
            return new PersonaSeedWrite(PersonaCreateResult.Invalid(PersonaAdminMessages.TemplateNotFound), null);
        }

        // 4. The handle must be free in this exercise (case-insensitive). The index settles a race below.
        var handle = normalized.Handle;
        if (await PersonaAdminQueries.IsHandleTakenAsync(_dbContext, exerciseId, handle, exceptPersonaId: null, cancellationToken))
        {
            return new PersonaSeedWrite(PersonaCreateResult.Conflict(PersonaAdminMessages.HandleTaken(handle)), null);
        }

        // 4b. #57: a persona created from a template with no avatar of its own gets a COPY of the template's avatar in
        //     this exercise's media (an ordinary exercise image from here on). A missing source is "no avatar" plus a
        //     warning (logged by the copier), never a failed create. It runs only AFTER every refusal decided up front
        //     (scope, validation, avatar, template, handle pre-check), so none of those 400/409s leaves a copied image.
        var avatarMediaId = normalized.AvatarMediaId;
        Guid? copiedAvatarId = null;
        if (avatarMediaId is null
            && normalized.TemplateId is { } sourceTemplateId
            && _avatarCopies is not null
            && _organizationContext.CurrentOrganizationId is { } organizationId
            && organizationId != Guid.Empty)
        {
            avatarMediaId = await _avatarCopies.CopyTemplateAvatarToExerciseAsync(organizationId, sourceTemplateId, cancellationToken);
            copiedAvatarId = avatarMediaId;
        }

        // 5. One write. The band is resolved by TryNormalize (the caller's, or the type's default).
        var band = normalized.AudienceBand!;
        var persona = new Persona
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            DisplayName = normalized.DisplayName,
            Handle = handle,
            Kind = kind,
            PersonaType = normalized.PersonaType,
            AudienceBand = band,
            AudienceMagnitude = PersonaCastSeeder.DeriveAudienceMagnitude(band, handle),
            Verified = normalized.Verified,
            AvatarMediaId = avatarMediaId,
            Castable = false,
            PersonaTemplateId = normalized.TemplateId,
            JoinedAt = joinedAt ?? Persona.DefaultJoinedAt,
            Bio = normalized.Bio,
            VoiceNotes = normalized.VoiceNotes,
            Backstory = normalized.Backstory,
            Location = null,
            BannerMediaId = null,
            CreatedByStaffUserId = staffUserId,
        };

        _dbContext.Personas.Add(persona);
        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException ex) when (PersonaAdminQueries.IsHandleUniqueViolation(ex))
        {
            // A concurrent create took the handle between the check and the write: the same 409, never a 500. The
            // persona is detached (never re-inserted by a later save on this context), and a template avatar copied in
            // 4b for it is deleted again, row and blob, best effort (#54: a seed's race skip leaves no orphan image).
            _dbContext.Entry(persona).State = EntityState.Detached;
            if (copiedAvatarId is { } orphan)
            {
                await _avatarCopies!.DiscardExerciseCopyAsync(orphan, cancellationToken);
            }

            return new PersonaSeedWrite(PersonaCreateResult.Conflict(PersonaAdminMessages.HandleTaken(handle)), null);
        }

        LogPersonaCreated(persona.Id, exerciseId, staffUserId);
        return new PersonaSeedWrite(null, persona);
    }

    private async Task<bool> IsTemplateInOrganizationAsync(Guid templateId, CancellationToken cancellationToken)
    {
        if (_organizationContext.CurrentOrganizationId is not { } organizationId || organizationId == Guid.Empty)
        {
            return false;
        }

        return await _dbContext.PersonaTemplates
            .AsNoTracking()
            .AnyAsync(template => template.Id == templateId && template.OrganizationId == organizationId, cancellationToken);
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "Persona {PersonaId} created in exercise {ExerciseId} by staff user {StaffUserId}.")]
    private partial void LogPersonaCreated(Guid personaId, Guid exerciseId, Guid staffUserId);
}

/// <summary>
/// What <see cref="PersonaCreateService.CreateForSeedAsync"/> did (persona-management 02, #54): a refusal (400 / 409 /
/// scope outcome, nothing written), or the persona row it saved (tracked by the caller's context).
/// </summary>
/// <param name="Refusal">The refusal, or <c>null</c> when the persona was written.</param>
/// <param name="Persona">The written persona, or <c>null</c> when refused.</param>
internal sealed record PersonaSeedWrite(PersonaCreateResult? Refusal, Persona? Persona);

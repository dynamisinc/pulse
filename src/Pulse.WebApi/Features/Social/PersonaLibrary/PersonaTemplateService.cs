namespace Pulse.WebApi.Features.Social.PersonaLibrary;

using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Social.PersonaAdmin;

/// <summary>
/// The organization persona library (persona-management 01, #53; COR-020): list, create, edit, clone, archive and
/// restore <see cref="PersonaTemplate"/> rows. Scoped, matching the <see cref="PulseDbContext"/> unit of work. The
/// endpoints call it after the library gates; save-to-library calls <see cref="CreateAsync"/> in-process.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (COR-010).</b> The organization is ALWAYS the caller's own (<see cref="PersonaLibraryCaller"/>,
/// server-resolved); no input carries one. Every read runs through the central organization filter AND restates
/// <c>OrganizationId</c> (defense in depth), so another organization's template id is indistinguishable from an unknown
/// one (bare 404), and handle uniqueness is per organization only.
/// </para>
/// <para>
/// <b>Handles.</b> Unique per organization, case-insensitively (the CI collation), archived templates included. The
/// pre-write check answers the common 409; a race is settled by <c>IX_PersonaTemplates_OrganizationId_Handle</c>, whose
/// violation maps to the same 409, never a 500.
/// </para>
/// <para>
/// <b>Snapshot, never live-linked.</b> Nothing here touches a <see cref="Persona"/>: an edit to a template never changes a
/// persona created from it (build decision 3).
/// </para>
/// <para>
/// <b>No XC-004 event.</b> A template lives outside every exercise, so there is no exercise to stamp an event with
/// (contract "Telemetry"); each write leaves an operational log line with ids only.
/// </para>
/// </remarks>
public sealed partial class PersonaTemplateService
{
    /// <summary>The per-organization unique handle index (migration <c>PersonaTemplatesAndArchive</c>).</summary>
    public const string HandleIndexName = "IX_PersonaTemplates_OrganizationId_Handle";

    private readonly PulseDbContext _dbContext;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<PersonaTemplateService> _logger;
    private readonly PersonaTemplateAvatarService? _avatars;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The persistence context (its central organization filter bounds every read).</param>
    /// <param name="timeProvider">The server clock (the <c>CreatedAt</c> / <c>UpdatedAt</c> stamps).</param>
    /// <param name="logger">Operational log. Never telemetry.</param>
    /// <param name="avatars">
    /// The template avatar rules and projection (persona-management 05, #57). Registered in the host; when absent, every
    /// template reads without an avatar and a body that names one is refused.
    /// </param>
    public PersonaTemplateService(
        PulseDbContext dbContext,
        TimeProvider timeProvider,
        ILogger<PersonaTemplateService> logger,
        PersonaTemplateAvatarService? avatars = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(logger);

        _dbContext = dbContext;
        _timeProvider = timeProvider;
        _logger = logger;
        _avatars = avatars;
    }

    /// <summary>Lists the caller's organization's templates, by display name then handle.</summary>
    /// <param name="caller">The server-resolved caller.</param>
    /// <param name="includeArchived">Whether archived templates are included.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The templates.</returns>
    public async Task<IReadOnlyList<PersonaTemplateDto>> ListAsync(
        PersonaLibraryCaller caller, bool includeArchived, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(caller);

        var rows = await _dbContext.PersonaTemplates
            .AsNoTracking()
            .Where(template => template.OrganizationId == caller.OrganizationId
                && (includeArchived || template.ArchivedAt == null))
            .OrderBy(template => template.DisplayName)
            .ThenBy(template => template.Handle)
            .ToListAsync(cancellationToken);

        var avatars = await ProjectAvatarsAsync(caller, rows, cancellationToken);
        return rows.ConvertAll(template => PersonaTemplateDto.FromTemplate(template, avatars.GetValueOrDefault(template.Id)));
    }

    /// <summary>Creates a template in the caller's organization.</summary>
    /// <param name="caller">The server-resolved caller (organization and creator).</param>
    /// <param name="input">The template. Re-normalized here, whoever built it.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Created, Invalid or Conflict.</returns>
    public async Task<PersonaTemplateResult> CreateAsync(
        PersonaLibraryCaller caller, PersonaTemplateInput input, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(caller);
        ArgumentNullException.ThrowIfNull(input);

        if (!input.TryNormalize(out var normalized, out var kind, out var error))
        {
            return PersonaTemplateResult.Invalid(error);
        }

        var avatarError = await ValidateAvatarAsync(
            caller, normalized.AvatarLibraryId, normalized.AvatarOrganizationMediaId, cancellationToken);
        if (avatarError is not null)
        {
            return PersonaTemplateResult.Invalid(avatarError);
        }

        if (await IsHandleTakenAsync(caller.OrganizationId, normalized.Handle, exceptTemplateId: null, cancellationToken))
        {
            return PersonaTemplateResult.Conflict(PersonaTemplateMessages.HandleTaken(normalized.Handle));
        }

        var now = _timeProvider.GetUtcNow();
        var template = new PersonaTemplate
        {
            Id = Guid.NewGuid(),
            OrganizationId = caller.OrganizationId,
            DisplayName = normalized.DisplayName,
            Handle = normalized.Handle,
            Kind = kind,
            PersonaType = normalized.PersonaType,
            Verified = normalized.Verified ?? false,
            AudienceBand = normalized.AudienceBand!,
            Bio = normalized.Bio,
            VoiceNotes = normalized.VoiceNotes,
            Backstory = normalized.Backstory,
            ArchivedAt = null,
            CreatedAt = now,
            UpdatedAt = now,
            CreatedByStaffUserId = caller.StaffUserId,
            AvatarLibraryId = normalized.AvatarLibraryId,
            AvatarOrganizationMediaId = normalized.AvatarOrganizationMediaId,
        };

        var conflict = await SaveNewAsync(template, cancellationToken);
        if (conflict is not null)
        {
            return conflict;
        }

        LogTemplateWritten("created", template.Id, caller.OrganizationId, caller.StaffUserId);
        return PersonaTemplateResult.Created(await ToDtoAsync(caller, template, cancellationToken));
    }

    /// <summary>Applies a merge-patch to one of the caller's organization's templates (archived ones included).</summary>
    /// <param name="caller">The server-resolved caller.</param>
    /// <param name="templateId">The template (route).</param>
    /// <param name="patch">The validated patch.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Updated, NotFound or Conflict.</returns>
    public async Task<PersonaTemplateResult> UpdateAsync(
        PersonaLibraryCaller caller, Guid templateId, PersonaTemplatePatch patch, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(caller);
        ArgumentNullException.ThrowIfNull(patch);

        var template = await FindAsync(caller, templateId, cancellationToken);
        if (template is null)
        {
            return PersonaTemplateResult.NotFound();
        }

        var avatarError = await ValidateAvatarAsync(
            caller, patch.AvatarLibraryId.Value, patch.AvatarOrganizationMediaId.Value, cancellationToken);
        if (avatarError is not null)
        {
            return PersonaTemplateResult.Invalid(avatarError);
        }

        // Re-sending the template's own handle (any case) is not a conflict: the check excludes this row.
        if (patch.Handle.IsPresent
            && await IsHandleTakenAsync(caller.OrganizationId, patch.Handle.Value, template.Id, cancellationToken))
        {
            return PersonaTemplateResult.Conflict(PersonaTemplateMessages.HandleTaken(patch.Handle.Value));
        }

        if (patch.ApplyTo(template))
        {
            template.UpdatedAt = _timeProvider.GetUtcNow();
            try
            {
                await _dbContext.SaveChangesAsync(cancellationToken);
            }
            catch (DbUpdateException ex) when (patch.Handle.IsPresent && PersonaAdminQueries.IsUniqueViolation(ex, HandleIndexName))
            {
                _dbContext.Entry(template).State = EntityState.Detached;
                return PersonaTemplateResult.Conflict(PersonaTemplateMessages.HandleTaken(patch.Handle.Value));
            }

            LogTemplateEdited(template.Id, caller.OrganizationId, caller.StaffUserId, patch.PresentFieldNames);
        }

        return PersonaTemplateResult.Updated(await ToDtoAsync(caller, template, cancellationToken));
    }

    /// <summary>
    /// Clones a template (archived sources allowed; the copy is active). The copy's handle is the source's with
    /// <c>_copy</c> appended, then <c>_copy2</c>, <c>_copy3</c> … until free in the organization; the source part is cut
    /// so the result stays within the 30-character handle rule (<see cref="CloneHandle"/>).
    /// </summary>
    /// <param name="caller">The server-resolved caller.</param>
    /// <param name="templateId">The source template (route).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Created, NotFound or (on a lost race) Conflict.</returns>
    public async Task<PersonaTemplateResult> CloneAsync(
        PersonaLibraryCaller caller, Guid templateId, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(caller);

        var source = await FindAsync(caller, templateId, cancellationToken, tracked: false);
        if (source is null)
        {
            return PersonaTemplateResult.NotFound();
        }

        var taken = await _dbContext.PersonaTemplates
            .AsNoTracking()
            .Where(template => template.OrganizationId == caller.OrganizationId)
            .Select(template => template.Handle)
            .ToListAsync(cancellationToken);
        var handle = CloneHandle(source.Handle, taken.ToHashSet(StringComparer.OrdinalIgnoreCase));

        var now = _timeProvider.GetUtcNow();
        var copy = new PersonaTemplate
        {
            Id = Guid.NewGuid(),
            OrganizationId = caller.OrganizationId,
            DisplayName = source.DisplayName,
            Handle = handle,
            Kind = source.Kind,
            PersonaType = source.PersonaType,
            Verified = source.Verified,
            AudienceBand = source.AudienceBand,
            Bio = source.Bio,
            VoiceNotes = source.VoiceNotes,
            Backstory = source.Backstory,
            ArchivedAt = null,
            CreatedAt = now,
            UpdatedAt = now,
            CreatedByStaffUserId = caller.StaffUserId,

            // #57: the copy shares the source's avatar (a library id, or the same organization image; neither is ever
            // deleted, XC-010).
            AvatarLibraryId = source.AvatarLibraryId,
            AvatarOrganizationMediaId = source.AvatarOrganizationMediaId,
        };

        var conflict = await SaveNewAsync(copy, cancellationToken);
        if (conflict is not null)
        {
            return conflict;
        }

        LogTemplateCloned(copy.Id, source.Id, caller.OrganizationId, caller.StaffUserId);
        return PersonaTemplateResult.Created(await ToDtoAsync(caller, copy, cancellationToken));
    }

    /// <summary>Archives a template (soft, XC-010; idempotent: an archived template keeps its original instant).</summary>
    /// <param name="caller">The server-resolved caller.</param>
    /// <param name="templateId">The template (route).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Updated or NotFound.</returns>
    public Task<PersonaTemplateResult> ArchiveAsync(
        PersonaLibraryCaller caller, Guid templateId, CancellationToken cancellationToken = default) =>
        SetArchivedAsync(caller, templateId, archive: true, cancellationToken);

    /// <summary>Restores an archived template (idempotent).</summary>
    /// <param name="caller">The server-resolved caller.</param>
    /// <param name="templateId">The template (route).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Updated or NotFound.</returns>
    public Task<PersonaTemplateResult> RestoreAsync(
        PersonaLibraryCaller caller, Guid templateId, CancellationToken cancellationToken = default) =>
        SetArchivedAsync(caller, templateId, archive: false, cancellationToken);

    /// <summary>
    /// The clone handle rule (#53, decision 5): the source handle's rule characters (a legacy leading <c>@</c> or any
    /// other character is dropped) plus <c>_copy</c>, then <c>_copy2</c>, <c>_copy3</c> …, the first that
    /// <paramref name="taken"/> does not hold; the source part is cut so the result is at most
    /// <see cref="PersonaHandleRule.MaxLength"/> characters.
    /// </summary>
    /// <param name="sourceHandle">The source template's stored handle.</param>
    /// <param name="taken">Every handle in the organization (a case-insensitive set).</param>
    /// <returns>The copy's handle.</returns>
    public static string CloneHandle(string sourceHandle, IReadOnlySet<string> taken)
    {
        ArgumentNullException.ThrowIfNull(sourceHandle);
        ArgumentNullException.ThrowIfNull(taken);

        var stem = new string(sourceHandle.Where(c => char.IsAsciiLetterOrDigit(c) || c == '_').ToArray());
        if (stem.Length == 0)
        {
            stem = "template";
        }

        for (var n = 1; ; n++)
        {
            var suffix = n == 1 ? "_copy" : "_copy" + n.ToString(CultureInfo.InvariantCulture);
            var candidate = stem[..Math.Min(stem.Length, PersonaHandleRule.MaxLength - suffix.Length)] + suffix;
            if (!taken.Contains(candidate))
            {
                return candidate;
            }
        }
    }

    private async Task<PersonaTemplateResult> SetArchivedAsync(
        PersonaLibraryCaller caller, Guid templateId, bool archive, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(caller);

        var template = await FindAsync(caller, templateId, cancellationToken);
        if (template is null)
        {
            return PersonaTemplateResult.NotFound();
        }

        if ((template.ArchivedAt is not null) != archive)
        {
            var now = _timeProvider.GetUtcNow();
            template.ArchivedAt = archive ? now : null;
            template.UpdatedAt = now;
            await _dbContext.SaveChangesAsync(cancellationToken);
            LogTemplateWritten(archive ? "archived" : "restored", template.Id, caller.OrganizationId, caller.StaffUserId);
        }

        return PersonaTemplateResult.Updated(await ToDtoAsync(caller, template, cancellationToken));
    }

    /// <summary>
    /// Runs the create checks that do not depend on the avatar (normalization and the handle-taken check), without writing
    /// anything. Save-to-library (#57) calls it BEFORE copying the persona's avatar into organization media, so a 400 or a
    /// double-click 409 leaves no orphan image behind.
    /// </summary>
    /// <param name="caller">The server-resolved caller.</param>
    /// <param name="input">The template that would be created (its avatar members are ignored here).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The Invalid or Conflict result that <see cref="CreateAsync"/> would return, or <c>null</c> when it would pass.</returns>
    public async Task<PersonaTemplateResult?> PrecheckCreateAsync(
        PersonaLibraryCaller caller, PersonaTemplateInput input, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(caller);
        ArgumentNullException.ThrowIfNull(input);

        if (!input.TryNormalize(out var normalized, out _, out var error))
        {
            return PersonaTemplateResult.Invalid(error);
        }

        return await IsHandleTakenAsync(caller.OrganizationId, normalized.Handle, exceptTemplateId: null, cancellationToken)
            ? PersonaTemplateResult.Conflict(PersonaTemplateMessages.HandleTaken(normalized.Handle))
            : null;
    }

    /// <summary>
    /// The avatar rule (#57): a library id must be in the bundled library, a media id an image of the caller's own
    /// organization. Without the avatar service, any avatar is refused (fail closed).
    /// </summary>
    private async Task<string?> ValidateAvatarAsync(
        PersonaLibraryCaller caller, string? libraryId, Guid? organizationMediaId, CancellationToken cancellationToken)
    {
        if (libraryId is null && organizationMediaId is null)
        {
            return null;
        }

        if (_avatars is null)
        {
            return libraryId is not null
                ? PersonaTemplateMessages.UnknownAvatarLibraryItem(libraryId)
                : PersonaTemplateMessages.AvatarMediaNotInOrganization;
        }

        return await _avatars.ValidateAsync(caller.OrganizationId, libraryId, organizationMediaId, cancellationToken);
    }

    private async Task<IReadOnlyDictionary<Guid, PersonaTemplateAvatarDto>> ProjectAvatarsAsync(
        PersonaLibraryCaller caller, IReadOnlyCollection<PersonaTemplate> templates, CancellationToken cancellationToken) =>
        _avatars is null
            ? new Dictionary<Guid, PersonaTemplateAvatarDto>()
            : await _avatars.ProjectAsync(caller.OrganizationId, templates, cancellationToken);

    private async Task<PersonaTemplateDto> ToDtoAsync(
        PersonaLibraryCaller caller, PersonaTemplate template, CancellationToken cancellationToken)
    {
        var avatars = await ProjectAvatarsAsync(caller, [template], cancellationToken);
        return PersonaTemplateDto.FromTemplate(template, avatars.GetValueOrDefault(template.Id));
    }

    /// <summary>Finds a template of the caller's organization (central filter + restated organization).</summary>
    private Task<PersonaTemplate?> FindAsync(
        PersonaLibraryCaller caller, Guid templateId, CancellationToken cancellationToken, bool tracked = true)
    {
        var query = tracked ? _dbContext.PersonaTemplates : _dbContext.PersonaTemplates.AsNoTracking();
        return query.FirstOrDefaultAsync(
            template => template.Id == templateId && template.OrganizationId == caller.OrganizationId,
            cancellationToken);
    }

    private Task<bool> IsHandleTakenAsync(
        Guid organizationId, string handle, Guid? exceptTemplateId, CancellationToken cancellationToken) =>
        _dbContext.PersonaTemplates
            .AsNoTracking()
            .AnyAsync(
                template => template.OrganizationId == organizationId
                    && template.Handle == handle
                    && (exceptTemplateId == null || template.Id != exceptTemplateId),
                cancellationToken);

    /// <summary>Adds and saves a new template; a lost handle race is the 409 (and the row is detached), never a 500.</summary>
    private async Task<PersonaTemplateResult?> SaveNewAsync(PersonaTemplate template, CancellationToken cancellationToken)
    {
        _dbContext.PersonaTemplates.Add(template);
        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
            return null;
        }
        catch (DbUpdateException ex) when (PersonaAdminQueries.IsUniqueViolation(ex, HandleIndexName))
        {
            _dbContext.Entry(template).State = EntityState.Detached;
            return PersonaTemplateResult.Conflict(PersonaTemplateMessages.HandleTaken(template.Handle));
        }
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "Persona template {TemplateId} {Action} in organization {OrganizationId} by staff user {StaffUserId}.")]
    private partial void LogTemplateWritten(string action, Guid templateId, Guid organizationId, Guid staffUserId);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Information,
        Message = "Persona template {TemplateId} edited in organization {OrganizationId} by staff user {StaffUserId} (fields {Fields}).")]
    private partial void LogTemplateEdited(Guid templateId, Guid organizationId, Guid staffUserId, IReadOnlyList<string> fields);

    [LoggerMessage(
        EventId = 3,
        Level = LogLevel.Information,
        Message = "Persona template {TemplateId} cloned from {SourceTemplateId} in organization {OrganizationId} by staff user {StaffUserId}.")]
    private partial void LogTemplateCloned(Guid templateId, Guid sourceTemplateId, Guid organizationId, Guid staffUserId);
}

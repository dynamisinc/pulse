namespace Pulse.WebApi.Features.Social.PersonaLibrary;

using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Social.AvatarLibrary;

/// <summary>
/// A template's avatar on the wire (persona-management 05, #57):
/// <c>{ source: 'library' | 'upload', libraryId?, mediaId?, url }</c>. Staff world only.
/// </summary>
public sealed class PersonaTemplateAvatarDto
{
    /// <summary>The <see cref="Source"/> of a bundled-library avatar.</summary>
    public const string LibrarySource = "library";

    /// <summary>The <see cref="Source"/> of an organization upload.</summary>
    public const string UploadSource = "upload";

    /// <summary><c>library</c> or <c>upload</c>.</summary>
    [JsonPropertyName("source")]
    public required string Source { get; init; }

    /// <summary>The library item id, for a library avatar; omitted otherwise.</summary>
    [JsonPropertyName("libraryId")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? LibraryId { get; init; }

    /// <summary>The organization media id, for an upload; omitted otherwise.</summary>
    [JsonPropertyName("mediaId")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? MediaId { get; init; }

    /// <summary>
    /// The image URL: the library image route (relative to the API host) for a library avatar, or the signed read URL of
    /// an upload.
    /// </summary>
    [JsonPropertyName("url")]
    public required string Url { get; init; }
}

/// <summary>
/// The one fault predicate of the best-effort avatar paths (persona-management 05, #57): template avatar signing and both
/// avatar copies.
/// </summary>
internal static class PersonaAvatarFaults
{
    /// <summary>
    /// A fault the best-effort path absorbs as "no avatar" (a Blob / SAS outage, an I/O error): anything but cancellation
    /// and a scope violation, which must still surface (a scope violation is a bug, never "no avatar").
    /// </summary>
    /// <param name="exception">The fault.</param>
    /// <returns><c>true</c> when the fault degrades to "no avatar".</returns>
    public static bool IsStorageFault(Exception exception) =>
        exception is not OperationCanceledException
            and not ExerciseScopeViolationException
            and not OrganizationScopeViolationException;
}

/// <summary>
/// Validates and projects template avatars (persona-management 05, #57). Scoped, matching the request's
/// <see cref="PulseDbContext"/> (whose central organization filter bounds every read here).
/// </summary>
/// <remarks>
/// <b>Isolation (COR-010).</b> An organization media id is resolved through the org-filtered set AND the restated
/// <c>OrganizationId</c>, so another organization's image reads exactly like an unknown id (one 400 text). Signing goes
/// through <see cref="IOrganizationMediaUrlSigner"/>, which refuses any blob outside the caller's organization.
/// </remarks>
public sealed partial class PersonaTemplateAvatarService
{
    private readonly PulseDbContext _dbContext;
    private readonly AvatarLibraryCatalog _catalog;
    private readonly IOrganizationMediaUrlSigner _signer;
    private readonly ILogger<PersonaTemplateAvatarService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The persistence context.</param>
    /// <param name="catalog">The bundled library.</param>
    /// <param name="signer">The organization media signer.</param>
    /// <param name="logger">Operational log.</param>
    public PersonaTemplateAvatarService(
        PulseDbContext dbContext,
        AvatarLibraryCatalog catalog,
        IOrganizationMediaUrlSigner signer,
        ILogger<PersonaTemplateAvatarService> logger)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(catalog);
        ArgumentNullException.ThrowIfNull(signer);
        ArgumentNullException.ThrowIfNull(logger);

        _dbContext = dbContext;
        _catalog = catalog;
        _signer = signer;
        _logger = logger;
    }

    /// <summary>
    /// Checks a template avatar choice: a library id must be in the library, a media id must be an image of
    /// <paramref name="organizationId"/>'s own media.
    /// </summary>
    /// <param name="organizationId">The caller's organization.</param>
    /// <param name="libraryId">The library id, or <c>null</c>.</param>
    /// <param name="organizationMediaId">The organization media id, or <c>null</c>.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The 400 message, or <c>null</c> when acceptable.</returns>
    public async Task<string?> ValidateAsync(
        Guid organizationId, string? libraryId, Guid? organizationMediaId, CancellationToken cancellationToken = default)
    {
        if (libraryId is not null && !_catalog.TryGet(libraryId, out _))
        {
            return PersonaTemplateMessages.UnknownAvatarLibraryItem(libraryId);
        }

        if (organizationMediaId is { } mediaId
            && !await _dbContext.OrganizationMediaAssets
                .AsNoTracking()
                .AnyAsync(
                    asset => asset.Id == mediaId && asset.OrganizationId == organizationId && asset.Kind == MediaKinds.Image,
                    cancellationToken))
        {
            return PersonaTemplateMessages.AvatarMediaNotInOrganization;
        }

        return null;
    }

    /// <summary>
    /// Projects the avatars of <paramref name="templates"/>, keyed by template id; a template without one is absent. An
    /// upload whose URL cannot be signed (a storage outage) is left out, with a warning, rather than failing the read.
    /// </summary>
    /// <param name="organizationId">The caller's organization.</param>
    /// <param name="templates">The templates.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The avatar per template id.</returns>
    public async Task<IReadOnlyDictionary<Guid, PersonaTemplateAvatarDto>> ProjectAsync(
        Guid organizationId, IReadOnlyCollection<PersonaTemplate> templates, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(templates);

        var avatars = new Dictionary<Guid, PersonaTemplateAvatarDto>();
        foreach (var template in templates.Where(t => t.AvatarLibraryId is not null))
        {
            avatars[template.Id] = new PersonaTemplateAvatarDto
            {
                Source = PersonaTemplateAvatarDto.LibrarySource,
                LibraryId = template.AvatarLibraryId,
                Url = AvatarLibraryEndpoints.UrlFor(template.AvatarLibraryId!),
            };
        }

        var mediaIds = templates
            .Where(t => t.AvatarLibraryId is null && t.AvatarOrganizationMediaId is not null)
            .Select(t => t.AvatarOrganizationMediaId!.Value)
            .Distinct()
            .ToList();
        if (mediaIds.Count == 0)
        {
            return avatars;
        }

        var assets = await _dbContext.OrganizationMediaAssets
            .AsNoTracking()
            .Where(asset => mediaIds.Contains(asset.Id) && asset.OrganizationId == organizationId)
            .ToListAsync(cancellationToken);

        IReadOnlyDictionary<Guid, string> urls;
        try
        {
            urls = await _signer.GetReadUrlsAsync(assets, cancellationToken);
        }
#pragma warning disable CA1031 // Any signing fault (a SAS / user-delegation-key outage, a transport fault) is "no avatar", never a 500.
        catch (Exception ex) when (PersonaAvatarFaults.IsStorageFault(ex))
        {
            // A scope violation still throws: that is a bug, not an outage.
            LogAvatarUnsigned(ex, organizationId);
            return avatars;
        }
#pragma warning restore CA1031

        foreach (var template in templates)
        {
            if (template.AvatarLibraryId is null
                && template.AvatarOrganizationMediaId is { } mediaId
                && urls.TryGetValue(mediaId, out var url))
            {
                avatars[template.Id] = new PersonaTemplateAvatarDto
                {
                    Source = PersonaTemplateAvatarDto.UploadSource,
                    MediaId = mediaId.ToString(),
                    Url = url,
                };
            }
        }

        return avatars;
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Template avatars in organization {OrganizationId} could not be signed; they are left out of the response.")]
    private partial void LogAvatarUnsigned(Exception exception, Guid organizationId);
}

/// <summary>
/// Copies avatars between media scopes (persona-management 05, #57): a template's avatar into the CURRENT exercise's
/// media when a persona is created from it, and a persona's avatar into the organization's media when the persona is saved
/// to the library. Both are best effort: a missing source (a drop-in file removed, a blob gone) or a store outage gives
/// "no avatar" and a warning, never a failed create. Scoped.
/// </summary>
/// <remarks>
/// <para>
/// <b>No rate limiter (decision).</b> A copy happens at most once per persona create-from-template or save-to-library, and
/// each of those is itself a gated staff write, so the copies are bounded by the write they belong to.
/// </para>
/// <para>
/// <b>Isolation.</b> The exercise side goes through <see cref="MediaUploadService.ImportImageAssetAsync"/>, which takes the
/// exercise from <see cref="IExerciseContext"/> only and re-checks the staff caller's assignment. The organization side
/// reads the template's image through the org-filtered set with the organization restated, and writes through
/// <see cref="OrganizationMediaService"/> under the caller's own organization. Bytes are re-sniffed and re-bounded on every
/// copy.
/// </para>
/// </remarks>
public sealed partial class PersonaAvatarCopyService
{
    private readonly PulseDbContext _dbContext;
    private readonly AvatarLibraryCatalog _catalog;
    private readonly MediaUploadService _uploadService;
    private readonly OrganizationMediaService _organizationMedia;
    private readonly IMediaBlobReader _blobReader;
    private readonly ILogger<PersonaAvatarCopyService> _logger;
    private readonly List<string> _exerciseCopyBlobNames = [];

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The persistence context.</param>
    /// <param name="catalog">The bundled library.</param>
    /// <param name="uploadService">The exercise media pipeline (import).</param>
    /// <param name="organizationMedia">The organization media pipeline (import).</param>
    /// <param name="blobReader">Reads a stored blob back.</param>
    /// <param name="logger">Operational log.</param>
    public PersonaAvatarCopyService(
        PulseDbContext dbContext,
        AvatarLibraryCatalog catalog,
        MediaUploadService uploadService,
        OrganizationMediaService organizationMedia,
        IMediaBlobReader blobReader,
        ILogger<PersonaAvatarCopyService> logger)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(catalog);
        ArgumentNullException.ThrowIfNull(uploadService);
        ArgumentNullException.ThrowIfNull(organizationMedia);
        ArgumentNullException.ThrowIfNull(blobReader);
        ArgumentNullException.ThrowIfNull(logger);

        _dbContext = dbContext;
        _catalog = catalog;
        _uploadService = uploadService;
        _organizationMedia = organizationMedia;
        _blobReader = blobReader;
        _logger = logger;
    }

    /// <summary>
    /// The blob names of every template avatar this instance (one request scope) copied into exercise media, in copy
    /// order (persona-management 02, #54). A cast seed reads it to delete the blobs of copies its rolled-back transaction
    /// un-wrote (<see cref="DeleteExerciseCopyBlobsAsync"/>).
    /// </summary>
    public IReadOnlyList<string> ExerciseCopyBlobNames => _exerciseCopyBlobNames;

    /// <summary>
    /// Undoes a template avatar copy whose persona was never written (it lost a handle race): deletes the copied row and
    /// blob, best effort (persona-management 02, #54). See <see cref="MediaUploadService.DiscardImportedAssetAsync"/>.
    /// </summary>
    /// <param name="mediaId">The id <see cref="CopyTemplateAvatarToExerciseAsync"/> returned.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A task that completes when the attempt has finished.</returns>
    public Task DiscardExerciseCopyAsync(Guid mediaId, CancellationToken cancellationToken = default) =>
        _uploadService.DiscardImportedAssetAsync(mediaId, cancellationToken);

    /// <summary>
    /// Deletes, best effort, the blobs of exercise copies whose rows a rolled-back transaction un-wrote
    /// (persona-management 02, #54). Never throws a store fault (it runs on a failure path).
    /// </summary>
    /// <param name="blobNames">Names from <see cref="ExerciseCopyBlobNames"/>.</param>
    /// <returns>A task that completes when every attempt has finished.</returns>
    public Task DeleteExerciseCopyBlobsAsync(IReadOnlyCollection<string> blobNames) =>
        _uploadService.DeleteImportedBlobsAsync(blobNames);

    /// <summary>
    /// Copies the avatar of template <paramref name="templateId"/> (of <paramref name="organizationId"/>) into the current
    /// exercise's media.
    /// </summary>
    /// <param name="organizationId">The caller's organization (server-resolved).</param>
    /// <param name="templateId">The template, already resolved in that organization.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The new exercise media id, or <c>null</c> when the template has no avatar or the copy failed.</returns>
    public async Task<Guid?> CopyTemplateAvatarToExerciseAsync(
        Guid organizationId, Guid templateId, CancellationToken cancellationToken = default)
    {
        var template = await _dbContext.PersonaTemplates
            .AsNoTracking()
            .Where(candidate => candidate.Id == templateId && candidate.OrganizationId == organizationId)
            .Select(candidate => new { candidate.AvatarLibraryId, candidate.AvatarOrganizationMediaId })
            .FirstOrDefaultAsync(cancellationToken);
        if (template is null || (template.AvatarLibraryId is null && template.AvatarOrganizationMediaId is null))
        {
            return null;
        }

        try
        {
            string fileName;
            Stream? source;
            if (template.AvatarLibraryId is { } libraryId)
            {
                source = _catalog.TryGet(libraryId, out var item) ? AvatarLibraryCatalog.OpenRead(item) : null;
                fileName = item is null ? "avatar" : Path.GetFileName(item.FilePath);
            }
            else
            {
                var mediaId = template.AvatarOrganizationMediaId!.Value;
                var asset = await _dbContext.OrganizationMediaAssets
                    .AsNoTracking()
                    .FirstOrDefaultAsync(row => row.Id == mediaId && row.OrganizationId == organizationId, cancellationToken);
                source = asset is null ? null : await _blobReader.OpenReadAsync(asset.BlobName, cancellationToken);
                fileName = asset?.OriginalFileName ?? "avatar";
            }

            if (source is null)
            {
                LogTemplateAvatarMissing(templateId, organizationId);
                return null;
            }

            await using (source)
            {
                var imported = await _uploadService.ImportImageAssetAsync(source, fileName, cancellationToken);
                if (imported.Asset is { } created)
                {
                    _exerciseCopyBlobNames.Add(created.BlobName);
                    return created.Id;
                }

                LogTemplateAvatarNotCopied(templateId, organizationId, imported.Outcome.ToString());
                return null;
            }
        }
#pragma warning disable CA1031 // Best effort: a Blob / I/O fault is "no avatar", never a failed create (scope violations still throw).
        catch (Exception ex) when (PersonaAvatarFaults.IsStorageFault(ex))
        {
            LogTemplateAvatarNotCopied(templateId, organizationId, ex.GetType().Name);
            return null;
        }
#pragma warning restore CA1031
    }

    /// <summary>
    /// Copies the exercise image <paramref name="mediaId"/> (an avatar of a persona in <paramref name="exerciseId"/>) into
    /// the caller's organization media.
    /// </summary>
    /// <param name="exerciseId">The persona's exercise (the server-resolved scope).</param>
    /// <param name="mediaId">The persona's avatar media id.</param>
    /// <param name="caller">The library caller (organization and staff user, server-resolved).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The new organization media id, or <c>null</c> when the copy failed.</returns>
    public async Task<Guid?> CopyExerciseImageToOrganizationAsync(
        Guid exerciseId, Guid mediaId, PersonaLibraryCaller caller, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(caller);

        var asset = await _dbContext.MediaAssets
            .AsNoTracking()
            .FirstOrDefaultAsync(
                row => row.Id == mediaId && row.ExerciseId == exerciseId && row.Kind == MediaKinds.Image, cancellationToken);
        try
        {
            var source = asset is null ? null : await _blobReader.OpenReadAsync(asset.BlobName, cancellationToken);
            if (source is null)
            {
                LogPersonaAvatarMissing(mediaId, exerciseId);
                return null;
            }

            await using (source)
            {
                var imported = await _organizationMedia.ImportAsync(
                    caller.OrganizationId, caller.StaffUserId, source, asset!.OriginalFileName, cancellationToken);
                if (imported.Asset is { } created)
                {
                    return created.Id;
                }

                LogPersonaAvatarNotCopied(mediaId, exerciseId, imported.Outcome.ToString());
                return null;
            }
        }
#pragma warning disable CA1031 // Best effort: a Blob / I/O fault is "no avatar", never a failed create (scope violations still throw).
        catch (Exception ex) when (PersonaAvatarFaults.IsStorageFault(ex))
        {
            LogPersonaAvatarNotCopied(mediaId, exerciseId, ex.GetType().Name);
            return null;
        }
#pragma warning restore CA1031
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Template {TemplateId} in organization {OrganizationId} names an avatar whose file is missing; the persona is created without an avatar.")]
    private partial void LogTemplateAvatarMissing(Guid templateId, Guid organizationId);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Warning,
        Message = "The avatar of template {TemplateId} in organization {OrganizationId} could not be copied ({Outcome}); the persona is created without an avatar.")]
    private partial void LogTemplateAvatarNotCopied(Guid templateId, Guid organizationId, string outcome);

    [LoggerMessage(
        EventId = 3,
        Level = LogLevel.Warning,
        Message = "Avatar {MediaId} in exercise {ExerciseId} could not be read; the template is saved without an avatar.")]
    private partial void LogPersonaAvatarMissing(Guid mediaId, Guid exerciseId);

    [LoggerMessage(
        EventId = 4,
        Level = LogLevel.Warning,
        Message = "Avatar {MediaId} in exercise {ExerciseId} could not be copied to the library ({Outcome}); the template is saved without an avatar.")]
    private partial void LogPersonaAvatarNotCopied(Guid mediaId, Guid exerciseId, string outcome);
}

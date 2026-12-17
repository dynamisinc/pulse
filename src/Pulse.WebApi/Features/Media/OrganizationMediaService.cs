namespace Pulse.WebApi.Features.Media;

using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.Net.Http.Headers;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;

/// <summary>The 201 body of an organization media upload (persona-management 05, #57): <c>{ id, url }</c>.</summary>
public sealed class OrganizationMediaView
{
    /// <summary>The new <see cref="OrganizationMediaAsset"/> id (what a template's <c>avatarOrganizationMediaId</c> names).</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>The signed read URL.</summary>
    [JsonPropertyName("url")]
    public required string Url { get; init; }
}

/// <summary>The result of <see cref="OrganizationMediaService.UploadAsync"/>.</summary>
/// <param name="Outcome">The outcome (the upload vocabulary; never <see cref="MediaUploadOutcome.ScopeUnresolved"/>).</param>
/// <param name="View">The 201 body, on <see cref="MediaUploadOutcome.Created"/>.</param>
/// <param name="Error">The client-facing message for a 4xx outcome.</param>
public sealed record OrganizationMediaUploadResult(MediaUploadOutcome Outcome, OrganizationMediaView? View, string? Error);

/// <summary>
/// Organization media (persona-management 05, #57): template avatar uploads, and the in-process copy of an exercise
/// persona's avatar into the organization's library (save-to-library). Images only (png / jpeg / gif / webp), under the
/// image ceiling, typed by MAGIC BYTES alone, stored at <c>org/{organizationId:D}/templates/{id:N}.{ext}</c>. Scoped,
/// matching the <see cref="PulseDbContext"/> unit of work.
/// </summary>
/// <remarks>
/// <para>
/// <b>Server-authoritative.</b> The organization and the uploader are parameters the caller takes from the
/// server-resolved session (<c>PersonaLibraryCaller</c>), never from the body. The central write guard refuses an empty
/// organization.
/// </para>
/// <para>
/// <b>No telemetry.</b> A template lives outside every exercise (story 01's contract), so there is no exercise to stamp
/// an XC-004 event with; each store leaves an operational log line with ids only.
/// </para>
/// </remarks>
public sealed partial class OrganizationMediaService
{
    private const string UnsupportedType = "Unsupported file type. Allowed: JPEG, PNG, GIF, WebP images.";

    private readonly PulseDbContext _dbContext;
    private readonly IMediaStore _store;
    private readonly IOrganizationMediaUrlSigner _signer;
    private readonly TimeProvider _timeProvider;
    private readonly MediaUploadOptions _options;
    private readonly ILogger<OrganizationMediaService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The persistence context.</param>
    /// <param name="store">The media store.</param>
    /// <param name="signer">The organization read-URL signer.</param>
    /// <param name="timeProvider">The server wall clock.</param>
    /// <param name="options">The upload limits (the image ceiling).</param>
    /// <param name="logger">Operational log (ids only).</param>
    public OrganizationMediaService(
        PulseDbContext dbContext,
        IMediaStore store,
        IOrganizationMediaUrlSigner signer,
        TimeProvider timeProvider,
        IOptions<MediaUploadOptions> options,
        ILogger<OrganizationMediaService> logger)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(store);
        ArgumentNullException.ThrowIfNull(signer);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(options);
        ArgumentNullException.ThrowIfNull(logger);

        _dbContext = dbContext;
        _store = store;
        _signer = signer;
        _timeProvider = timeProvider;
        _options = options.Value;
        _logger = logger;
    }

    /// <summary>
    /// <c>POST /api/staff/persona-templates/avatar</c>: one multipart <c>file</c> part, streamed (never buffered whole).
    /// 201 <c>{ id, url }</c>; 400 (malformed, no file, two files); 413; 415; 503 (no store, or the URL could not be
    /// signed after the row was written).
    /// </summary>
    /// <param name="organizationId">The caller's organization (server-resolved).</param>
    /// <param name="staffUserId">The uploading staff user (server-resolved).</param>
    /// <param name="contentType">The request's <c>Content-Type</c>.</param>
    /// <param name="body">The request body.</param>
    /// <param name="cancellationToken">Cancels the upload.</param>
    /// <returns>The outcome.</returns>
    public async Task<OrganizationMediaUploadResult> UploadAsync(
        Guid organizationId, Guid staffUserId, string? contentType, Stream body, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(body);

        if (!_store.IsConfigured)
        {
            return Failed(MediaUploadOutcome.StoreUnavailable);
        }

        var boundary = TryGetBoundary(contentType);
        if (boundary is null)
        {
            return Failed(MediaUploadOutcome.Invalid, "The request must be multipart/form-data with a 'file' part.");
        }

        var reader = new MultipartReader(boundary, body, MediaUploadService.ReadBufferBytes)
        {
            HeadersCountLimit = 8,
            HeadersLengthLimit = 4 * 1024,
            BodyLengthLimit = _options.ImageMaxBytes + MediaUploadOptions.MultipartOverheadBytes,
        };

        StoredBlob? stored = null;
        OrganizationMediaAsset? asset = null;
        try
        {
            try
            {
                MultipartSection? section;
                while ((section = await reader.ReadNextSectionAsync(cancellationToken)) is not null)
                {
                    if (!ContentDispositionHeaderValue.TryParse(section.ContentDisposition, out var disposition)
                        || !disposition.DispositionType.Equals("form-data", StringComparison.OrdinalIgnoreCase))
                    {
                        return Failed(MediaUploadOutcome.Invalid, "Every part must be form-data.");
                    }

                    var name = HeaderUtilities.RemoveQuotes(disposition.Name).Value ?? string.Empty;
                    if (!string.Equals(name, MediaUploadService.FileField, StringComparison.Ordinal))
                    {
                        // Unknown parts are ignored, drained forward-only.
                        await section.Body.CopyToAsync(Stream.Null, cancellationToken);
                        continue;
                    }

                    if (stored is not null)
                    {
                        return Failed(MediaUploadOutcome.Invalid, "Exactly one 'file' part is allowed.");
                    }

                    var fileName = HeaderUtilities.RemoveQuotes(disposition.FileNameStar).Value
                        ?? HeaderUtilities.RemoveQuotes(disposition.FileName).Value;
                    var blob = await StoreBlobAsync(organizationId, section.Body, fileName, cancellationToken);
                    if (blob.Stored is null)
                    {
                        return Failed(blob.Outcome, blob.Error);
                    }

                    stored = blob.Stored;
                }
            }
            catch (BadHttpRequestException exception) when (exception.StatusCode == StatusCodes.Status413PayloadTooLarge)
            {
                return Failed(MediaUploadOutcome.TooLarge, "The file is too large.");
            }
            catch (InvalidDataException)
            {
                return Failed(MediaUploadOutcome.Invalid, "The multipart body is malformed.");
            }
            catch (IOException) when (!cancellationToken.IsCancellationRequested)
            {
                return Failed(MediaUploadOutcome.Invalid, "The multipart body is malformed or truncated.");
            }

            if (stored is null)
            {
                return Failed(MediaUploadOutcome.Invalid, "A 'file' part is required.");
            }

            // The row is written only once the WHOLE body was read and accepted.
            asset = await PersistAsync(organizationId, staffUserId, stored, cancellationToken);
        }
        finally
        {
            if (stored is not null && asset is null)
            {
                await _store.DeleteAsync(stored.BlobName, CancellationToken.None);
            }
        }

        IReadOnlyDictionary<Guid, string> urls;
        try
        {
            urls = await _signer.GetReadUrlsAsync([asset], cancellationToken);
        }
#pragma warning disable CA1031 // A signing fault after the commit is a storage outage, answered 503, never a 500.
        catch (Exception ex) when (ex is not OperationCanceledException and not OrganizationScopeViolationException)
        {
            LogSigningFailed(ex, asset.Id, organizationId);
            return Failed(MediaUploadOutcome.StoreUnavailable);
        }
#pragma warning restore CA1031

        return new OrganizationMediaUploadResult(
            MediaUploadOutcome.Created, new OrganizationMediaView { Id = asset.Id.ToString(), Url = urls[asset.Id] }, null);
    }

    /// <summary>
    /// Stores server-held image bytes as a new organization image (save-to-library copies a persona's avatar here). Same
    /// checks as an upload.
    /// </summary>
    /// <param name="organizationId">The caller's organization (server-resolved).</param>
    /// <param name="staffUserId">The acting staff user (server-resolved).</param>
    /// <param name="content">The bytes, read once, forward-only (the caller disposes it).</param>
    /// <param name="originalFileName">The name recorded on the row (sanitized here).</param>
    /// <param name="cancellationToken">Cancels the store.</param>
    /// <returns>The new row, or the failure.</returns>
    public async Task<(MediaUploadOutcome Outcome, OrganizationMediaAsset? Asset, string? Error)> ImportAsync(
        Guid organizationId, Guid staffUserId, Stream content, string? originalFileName, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(content);

        if (!_store.IsConfigured)
        {
            return (MediaUploadOutcome.StoreUnavailable, null, null);
        }

        return await StoreAsync(organizationId, staffUserId, content, originalFileName, cancellationToken);
    }

    /// <summary>Sniffs, streams to the store under the image ceiling, and writes the row (or cleans the blob up).</summary>
    private async Task<(MediaUploadOutcome Outcome, OrganizationMediaAsset? Asset, string? Error)> StoreAsync(
        Guid organizationId, Guid staffUserId, Stream content, string? originalFileName, CancellationToken cancellationToken)
    {
        var blob = await StoreBlobAsync(organizationId, content, originalFileName, cancellationToken);
        if (blob.Stored is not { } stored)
        {
            return (blob.Outcome, null, blob.Error);
        }

        OrganizationMediaAsset? asset = null;
        try
        {
            asset = await PersistAsync(organizationId, staffUserId, stored, cancellationToken);
            return (MediaUploadOutcome.Created, asset, null);
        }
        finally
        {
            if (asset is null)
            {
                await _store.DeleteAsync(stored.BlobName, CancellationToken.None);
            }
        }
    }

    /// <summary>
    /// Sniffs the head and streams head + rest to the store under the image ceiling. A store that fails mid-save deletes
    /// its own partial (<see cref="IMediaStore"/> contract), so the blob is the caller's to clean up only once this
    /// returns it.
    /// </summary>
    private async Task<(MediaUploadOutcome Outcome, StoredBlob? Stored, string? Error)> StoreBlobAsync(
        Guid organizationId, Stream content, string? originalFileName, CancellationToken cancellationToken)
    {
        if (organizationId == Guid.Empty)
        {
            throw new OrganizationScopeViolationException("Organization media needs a resolved organization (COR-010, fail closed).");
        }

        var head = new byte[MediaSniffer.ReadHeadLength];
        var headLength = await content.ReadAtLeastAsync(head, head.Length, throwOnEndOfStream: false, cancellationToken);
        if (headLength == 0)
        {
            return (MediaUploadOutcome.UnsupportedMediaType, null, "The file is empty.");
        }

        var sniffed = MediaSniffer.Sniff(head.AsSpan(0, headLength));
        if (sniffed is null || sniffed.Kind != MediaKinds.Image)
        {
            return (MediaUploadOutcome.UnsupportedMediaType, null, UnsupportedType);
        }

        var assetId = Guid.NewGuid();
        var blobName = MediaBlobNames.BuildOrganization(organizationId, assetId, sniffed.Extension);
        try
        {
            var bytes = await _store.SaveAsync(
                blobName,
                sniffed.ContentType,
                new PrefixedReadStream(head.AsMemory(0, headLength), content),
                _options.ImageMaxBytes,
                cancellationToken);
            return (MediaUploadOutcome.Created, new StoredBlob(
                assetId, blobName, sniffed.ContentType, bytes, MediaUploadService.SanitizeFileName(originalFileName, sniffed.Extension)), null);
        }
        catch (MediaTooLargeException)
        {
            return (MediaUploadOutcome.TooLarge, null, "The file is too large.");
        }
    }

    /// <summary>Writes the one row for a stored blob.</summary>
    private async Task<OrganizationMediaAsset> PersistAsync(
        Guid organizationId, Guid staffUserId, StoredBlob stored, CancellationToken cancellationToken)
    {
        var asset = new OrganizationMediaAsset
        {
            Id = stored.AssetId,
            OrganizationId = organizationId,
            Kind = MediaKinds.Image,
            ContentType = stored.ContentType,
            BlobName = stored.BlobName,
            Bytes = stored.Bytes,
            OriginalFileName = stored.OriginalFileName,
            UploadedByStaffUserId = staffUserId,
            CreatedAt = _timeProvider.GetUtcNow(),
        };

        _dbContext.OrganizationMediaAssets.Add(asset);
        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
        }
        catch
        {
            // The caller deletes the blob; a still-tracked Added row would be re-inserted (pointing at a deleted blob) by
            // the scoped context's next SaveChanges — e.g. a save-to-library that absorbs this as "no avatar".
            _dbContext.Entry(asset).State = EntityState.Detached;
            throw;
        }

        LogStored(asset.Id, organizationId, staffUserId, asset.Bytes);
        return asset;
    }

    private static OrganizationMediaUploadResult Failed(MediaUploadOutcome outcome, string? error = null) => new(outcome, null, error);

    /// <summary>The multipart boundary of a <c>multipart/form-data</c> content type, or <c>null</c>.</summary>
    private static string? TryGetBoundary(string? contentType)
    {
        if (!MediaTypeHeaderValue.TryParse(contentType, out var mediaType)
            || !string.Equals(mediaType.MediaType.Value, "multipart/form-data", StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        var boundary = HeaderUtilities.RemoveQuotes(mediaType.Boundary).Value;
        return string.IsNullOrWhiteSpace(boundary) || boundary.Length > 70 ? null : boundary;
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "Organization image {AssetId} stored in organization {OrganizationId} by staff user {StaffUserId}: {Bytes} bytes.")]
    private partial void LogStored(Guid assetId, Guid organizationId, Guid staffUserId, long bytes);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Warning,
        Message = "Organization image {AssetId} in organization {OrganizationId} was stored, but its read URL could not be signed; answering 503.")]
    private partial void LogSigningFailed(Exception exception, Guid assetId, Guid organizationId);

    /// <summary>A blob this request wrote (deleted unless its row commits).</summary>
    private sealed record StoredBlob(Guid AssetId, string BlobName, string ContentType, long Bytes, string OriginalFileName);
}

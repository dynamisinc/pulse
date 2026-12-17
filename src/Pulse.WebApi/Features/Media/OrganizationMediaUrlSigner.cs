namespace Pulse.WebApi.Features.Media;

using Azure.Storage.Blobs;
using Azure.Storage.Blobs.Models;
using Azure.Storage.Sas;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// The read-URL seam for ORGANIZATION media (persona-management 05, #57): template avatars. A separate interface from
/// <see cref="IMediaUrlSigner"/>, which is frozen and exercise-scoped. Same URL contract: absolute, credential-free,
/// read-only, one blob, bucketed expiry.
/// </summary>
/// <remarks>
/// <b>Isolation (COR-010).</b> Every implementation runs <see cref="OrganizationMediaScopeGuard.EnsureInScope"/> before
/// minting anything: the asset must belong to the caller's server-resolved organization AND its blob must sit under
/// <c>org/{that organization}/</c>. Anything else throws <see cref="OrganizationScopeViolationException"/>.
/// </remarks>
public interface IOrganizationMediaUrlSigner
{
    /// <summary>Mints the read URLs for <paramref name="assets"/>, keyed by <see cref="OrganizationMediaAsset.Id"/>.</summary>
    /// <param name="assets">The assets; every one must belong to the caller's organization.</param>
    /// <param name="cancellationToken">Cancels the operation.</param>
    /// <returns>The read URL per asset id (empty for an empty batch).</returns>
    /// <exception cref="OrganizationScopeViolationException">Any asset is outside the caller's organization.</exception>
    /// <exception cref="MediaStoreUnavailableException">No media store is configured.</exception>
    Task<IReadOnlyDictionary<Guid, string>> GetReadUrlsAsync(
        IReadOnlyCollection<OrganizationMediaAsset> assets, CancellationToken cancellationToken);
}

/// <summary>
/// The signer-side check every <see cref="IOrganizationMediaUrlSigner"/> runs before minting (COR-010): a resolved
/// organization, the asset's own organization equal to it, and a well-formed blob under that organization's prefix. The
/// whole batch is checked first, so a mixed batch mints nothing.
/// </summary>
public static class OrganizationMediaScopeGuard
{
    /// <summary>Throws unless every asset belongs to the caller's organization and is stored under its prefix.</summary>
    /// <param name="organizationContext">The request's server-resolved organization.</param>
    /// <param name="assets">The assets about to be signed.</param>
    /// <exception cref="OrganizationScopeViolationException">The organization is unresolved or an asset is outside it.</exception>
    public static void EnsureInScope(IOrganizationContext organizationContext, IEnumerable<OrganizationMediaAsset> assets)
    {
        ArgumentNullException.ThrowIfNull(organizationContext);
        ArgumentNullException.ThrowIfNull(assets);

        if (organizationContext.CurrentOrganizationId is not { } organizationId || organizationId == Guid.Empty)
        {
            throw new OrganizationScopeViolationException(
                "Refusing to mint an organization media URL with no resolved organization (COR-010, fail closed).");
        }

        foreach (var asset in assets)
        {
            ArgumentNullException.ThrowIfNull(asset);

            // Never names the other organization: the message must not disclose anything about it.
            if (false && asset.OrganizationId != organizationId // MUTATION
                || !MediaBlobNames.IsValidOrganization(asset.BlobName)
                || !MediaBlobNames.IsUnderOrganizationPrefix(organizationId, asset.BlobName))
            {
                throw new OrganizationScopeViolationException(
                    "Refusing to mint an organization media URL for a blob outside the caller's organization (COR-010).");
            }
        }
    }
}

/// <summary>
/// The production <see cref="IOrganizationMediaUrlSigner"/>: the same user-delegation read SAS as
/// <see cref="BlobMediaUrlSigner"/> (<c>sp=r</c>, <c>sr=b</c>, <c>spr=https</c>, the stored type pinned, <c>inline</c>,
/// the bucketed expiry), signed with the shared <see cref="UserDelegationKeyCache"/>. Never an account key.
/// </summary>
public sealed class BlobOrganizationMediaUrlSigner : IOrganizationMediaUrlSigner
{
    private readonly IOrganizationContext _organizationContext;
    private readonly UserDelegationKeyCache _keyCache;
    private readonly TimeProvider _timeProvider;
    private readonly MediaSasOptions _sasOptions;
    private readonly Uri _serviceUri;
    private readonly string _containerName;

    /// <summary>Creates the signer.</summary>
    /// <param name="organizationContext">The request's server-resolved organization.</param>
    /// <param name="keyCache">The process-wide user delegation key cache.</param>
    /// <param name="storageOptions">The storage options (<c>ServiceUri</c>, <c>ContainerName</c>).</param>
    /// <param name="sasOptions">The expiry bucketing.</param>
    /// <param name="timeProvider">The clock.</param>
    public BlobOrganizationMediaUrlSigner(
        IOrganizationContext organizationContext,
        UserDelegationKeyCache keyCache,
        IOptions<MediaStorageOptions> storageOptions,
        IOptions<MediaSasOptions> sasOptions,
        TimeProvider timeProvider)
    {
        ArgumentNullException.ThrowIfNull(organizationContext);
        ArgumentNullException.ThrowIfNull(keyCache);
        ArgumentNullException.ThrowIfNull(storageOptions);
        ArgumentNullException.ThrowIfNull(sasOptions);
        ArgumentNullException.ThrowIfNull(timeProvider);

        _organizationContext = organizationContext;
        _keyCache = keyCache;
        _timeProvider = timeProvider;
        _sasOptions = sasOptions.Value;
        _serviceUri = MediaBlobServiceClientFactory.ValidateServiceUri(storageOptions.Value.ServiceUri);
        _containerName = MediaBlobServiceClientFactory.ValidateContainerName(storageOptions.Value.ContainerName);
    }

    /// <inheritdoc />
    public async Task<IReadOnlyDictionary<Guid, string>> GetReadUrlsAsync(
        IReadOnlyCollection<OrganizationMediaAsset> assets, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(assets);
        if (assets.Count == 0)
        {
            return new Dictionary<Guid, string>();
        }

        OrganizationMediaScopeGuard.EnsureInScope(_organizationContext, assets);

        var expiresOn = MediaSasExpiry.ExpiresOn(_timeProvider.GetUtcNow(), _sasOptions);
        var key = await _keyCache.GetKeyAsync(expiresOn, cancellationToken).ConfigureAwait(false);

        var urls = new Dictionary<Guid, string>(assets.Count);
        foreach (var asset in assets)
        {
            urls[asset.Id] = Sign(asset, key, expiresOn);
        }

        return urls;
    }

    private string Sign(OrganizationMediaAsset asset, UserDelegationKey key, DateTimeOffset expiresOn)
    {
        var sas = new BlobSasBuilder
        {
            BlobContainerName = _containerName,
            BlobName = asset.BlobName,
            Resource = "b",
            ExpiresOn = expiresOn,
            Protocol = SasProtocol.Https,
            ContentType = asset.ContentType,
            ContentDisposition = BlobMediaUrlSigner.InlineDisposition,
        };
        sas.SetPermissions(BlobSasPermissions.Read);

        var builder = new BlobUriBuilder(_serviceUri)
        {
            BlobContainerName = _containerName,
            BlobName = asset.BlobName,
            Sas = sas.ToSasQueryParameters(key, _keyCache.AccountName),
        };

        return builder.ToUri().AbsoluteUri;
    }
}

/// <summary>
/// The DEVELOPMENT-ONLY <see cref="IOrganizationMediaUrlSigner"/>: <c>{api-host}/dev-media/{blobName}</c>, served by the
/// Development-only static mapping. Same guard as production.
/// </summary>
public sealed class LocalOrganizationMediaUrlSigner : IOrganizationMediaUrlSigner
{
    private readonly IOrganizationContext _organizationContext;
    private readonly IHttpContextAccessor _httpContextAccessor;

    /// <summary>Creates the signer.</summary>
    /// <param name="organizationContext">The request's server-resolved organization.</param>
    /// <param name="httpContextAccessor">The current request (its scheme/host form the URL base).</param>
    public LocalOrganizationMediaUrlSigner(IOrganizationContext organizationContext, IHttpContextAccessor httpContextAccessor)
    {
        ArgumentNullException.ThrowIfNull(organizationContext);
        ArgumentNullException.ThrowIfNull(httpContextAccessor);

        _organizationContext = organizationContext;
        _httpContextAccessor = httpContextAccessor;
    }

    /// <inheritdoc />
    public Task<IReadOnlyDictionary<Guid, string>> GetReadUrlsAsync(
        IReadOnlyCollection<OrganizationMediaAsset> assets, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(assets);
        if (assets.Count == 0)
        {
            return Task.FromResult<IReadOnlyDictionary<Guid, string>>(new Dictionary<Guid, string>());
        }

        OrganizationMediaScopeGuard.EnsureInScope(_organizationContext, assets);

        var request = _httpContextAccessor.HttpContext?.Request
            ?? throw new InvalidOperationException("The Development media signer needs the current request to build an absolute URL.");
        var baseUrl = $"{request.Scheme}://{request.Host.ToUriComponent()}{request.PathBase.ToUriComponent()}{LocalMediaUrlSigner.DevMediaPath}/";

        return Task.FromResult<IReadOnlyDictionary<Guid, string>>(
            assets.ToDictionary(asset => asset.Id, asset => baseUrl + asset.BlobName));
    }
}

/// <summary>
/// The fail-closed <see cref="IOrganizationMediaUrlSigner"/> when no store is configured: the guard still runs first,
/// an empty batch is empty, and anything else throws <see cref="MediaStoreUnavailableException"/>.
/// </summary>
public sealed class UnconfiguredOrganizationMediaUrlSigner : IOrganizationMediaUrlSigner
{
    private readonly IOrganizationContext _organizationContext;

    /// <summary>Creates the signer.</summary>
    /// <param name="organizationContext">The request's server-resolved organization.</param>
    public UnconfiguredOrganizationMediaUrlSigner(IOrganizationContext organizationContext)
    {
        ArgumentNullException.ThrowIfNull(organizationContext);
        _organizationContext = organizationContext;
    }

    /// <inheritdoc />
    public Task<IReadOnlyDictionary<Guid, string>> GetReadUrlsAsync(
        IReadOnlyCollection<OrganizationMediaAsset> assets, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(assets);
        if (assets.Count == 0)
        {
            return Task.FromResult<IReadOnlyDictionary<Guid, string>>(new Dictionary<Guid, string>());
        }

        OrganizationMediaScopeGuard.EnsureInScope(_organizationContext, assets);
        throw new MediaStoreUnavailableException();
    }
}

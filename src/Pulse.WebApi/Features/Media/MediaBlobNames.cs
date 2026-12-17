namespace Pulse.WebApi.Features.Media;

using System.Text.RegularExpressions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// The one shape a media blob name may take — <c>{ExerciseId:D}/{Id:N}.{ext}</c> (implementation.md §1.2). Built
/// only from server-generated GUIDs and a sniffed extension, so no client byte ever reaches a blob path; the
/// stores re-validate it as defense in depth (no traversal, no other container path).
/// </summary>
public static partial class MediaBlobNames
{
    /// <summary>Builds the blob name for a new asset.</summary>
    /// <param name="exerciseId">The owning exercise (from the resolved scope).</param>
    /// <param name="assetId">The new asset's id.</param>
    /// <param name="extension">The sniffed extension (no dot).</param>
    /// <returns>The blob name.</returns>
    public static string Build(Guid exerciseId, Guid assetId, string extension)
    {
        ArgumentException.ThrowIfNullOrEmpty(extension);
        return $"{exerciseId:D}/{assetId:N}.{extension}";
    }

    /// <summary>
    /// Whether <paramref name="blobName"/> lives under <paramref name="exerciseId"/>'s own prefix
    /// (<c>{exerciseId:D}/</c>) — a row in exercise A must never point at a blob under exercise B's prefix.
    /// </summary>
    /// <param name="exerciseId">The asset's exercise.</param>
    /// <param name="blobName">The asset's blob name.</param>
    /// <returns><c>true</c> when the blob name starts with the exercise's own prefix.</returns>
    public static bool IsUnderExercisePrefix(Guid exerciseId, string? blobName) =>
        blobName is not null && blobName.StartsWith($"{exerciseId:D}/", StringComparison.Ordinal);

    /// <summary>Whether <paramref name="blobName"/> has the exact shape <see cref="Build"/> produces.</summary>
    /// <param name="blobName">The candidate blob name.</param>
    /// <returns><c>true</c> for a well-formed media blob name.</returns>
    public static bool IsValid(string? blobName) => blobName is not null && BlobNameRegex().IsMatch(blobName);

    /// <summary>
    /// Builds the blob name for a new ORGANIZATION media asset (persona-management 05, #57):
    /// <c>org/{organizationId:D}/templates/{assetId:N}.{ext}</c>. Like <see cref="Build"/>, built only from
    /// server-generated GUIDs and a sniffed extension. The <c>org/</c> prefix can never collide with an exercise blob,
    /// which always starts with a GUID.
    /// </summary>
    /// <param name="organizationId">The owning organization (from the server-resolved caller).</param>
    /// <param name="assetId">The new asset's id.</param>
    /// <param name="extension">The sniffed image extension (no dot).</param>
    /// <returns>The blob name.</returns>
    public static string BuildOrganization(Guid organizationId, Guid assetId, string extension)
    {
        ArgumentException.ThrowIfNullOrEmpty(extension);
        return $"{OrganizationPrefix(organizationId)}templates/{assetId:N}.{extension}";
    }

    /// <summary>The prefix every blob of <paramref name="organizationId"/> sits under: <c>org/{organizationId:D}/</c>.</summary>
    /// <param name="organizationId">The organization.</param>
    /// <returns>The prefix.</returns>
    public static string OrganizationPrefix(Guid organizationId) => $"org/{organizationId:D}/";

    /// <summary>Whether <paramref name="blobName"/> lives under <paramref name="organizationId"/>'s own prefix.</summary>
    /// <param name="organizationId">The organization.</param>
    /// <param name="blobName">The blob name.</param>
    /// <returns><c>true</c> when the blob name starts with <c>org/{organizationId:D}/</c>.</returns>
    public static bool IsUnderOrganizationPrefix(Guid organizationId, string? blobName) =>
        blobName is not null && blobName.StartsWith(OrganizationPrefix(organizationId), StringComparison.Ordinal);

    /// <summary>Whether <paramref name="blobName"/> has the exact shape <see cref="BuildOrganization"/> produces (images only).</summary>
    /// <param name="blobName">The candidate blob name.</param>
    /// <returns><c>true</c> for a well-formed organization media blob name.</returns>
    public static bool IsValidOrganization(string? blobName) =>
        blobName is not null && OrganizationBlobNameRegex().IsMatch(blobName);

    /// <summary>
    /// Whether a STORE may write, read or delete <paramref name="blobName"/>: either shape (<see cref="IsValid"/> or
    /// <see cref="IsValidOrganization"/>). The stores use this as their path-safety check; the signers keep their own,
    /// narrower check, so the exercise signer still refuses every organization blob.
    /// </summary>
    /// <param name="blobName">The candidate blob name.</param>
    /// <returns><c>true</c> for either well-formed shape.</returns>
    public static bool IsStorable(string? blobName) => IsValid(blobName) || IsValidOrganization(blobName);

    [GeneratedRegex(
        "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{32}\\.(jpg|png|gif|webp|mp4|webm|pdf)$",
        RegexOptions.CultureInvariant)]
    private static partial Regex BlobNameRegex();

    [GeneratedRegex(
        "^org/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/templates/[0-9a-f]{32}\\.(jpg|png|gif|webp)$",
        RegexOptions.CultureInvariant)]
    private static partial Regex OrganizationBlobNameRegex();
}

/// <summary>
/// The signer-side isolation check every <see cref="IMediaUrlSigner"/> runs BEFORE minting anything (COR-001 /
/// COR-002, DP-11): a URL is only ever minted for an asset whose <see cref="MediaAsset.ExerciseId"/> equals the
/// request's resolved scope AND whose <see cref="MediaAsset.BlobName"/> sits under that same exercise's prefix
/// (defense in depth next to <see cref="MediaBlobNames.IsValid"/>). An unresolved scope fails closed too.
/// </summary>
/// <remarks>
/// Signers return an empty map for an EMPTY batch before calling this, so a feed with no media never needs a scope;
/// any non-empty batch is checked in full.
/// </remarks>
public static class MediaScopeGuard
{
    /// <summary>
    /// Throws <see cref="ExerciseScopeViolationException"/> unless every asset belongs to the current scope and is
    /// stored under its own exercise's prefix. Checks the WHOLE batch first, so a mixed batch mints nothing at all.
    /// </summary>
    /// <param name="exerciseContext">The request's resolved scope.</param>
    /// <param name="assets">The assets about to be signed.</param>
    /// <exception cref="ExerciseScopeViolationException">The scope is unresolved or an asset is out of scope.</exception>
    public static void EnsureInScope(IExerciseContext exerciseContext, IEnumerable<MediaAsset> assets)
    {
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(assets);

        var scope = exerciseContext.CurrentExerciseId;
        if (scope is null || scope.Value == Guid.Empty)
        {
            throw new ExerciseScopeViolationException(
                "Refusing to mint a media URL with no resolved exercise scope (COR-001, fail closed).");
        }

        foreach (var asset in assets)
        {
            ArgumentNullException.ThrowIfNull(asset);
            if (asset.ExerciseId != scope.Value)
            {
                // Never names the other exercise — the message must not disclose anything about it.
                throw new ExerciseScopeViolationException(
                    "Refusing to mint a media URL for an asset outside the current exercise scope (COR-001/COR-002).");
            }

            if (!MediaBlobNames.IsUnderExercisePrefix(asset.ExerciseId, asset.BlobName))
            {
                // An in-scope row whose blob path points into another exercise's prefix would expose that blob.
                throw new ExerciseScopeViolationException(
                    "Refusing to mint a media URL for a blob outside its exercise's own prefix (COR-001/COR-002).");
            }
        }
    }
}

/// <summary>
/// The bucketed read-SAS expiry (implementation.md §1.4): <c>bucketStart = floor(now, BucketMinutes)</c>,
/// <c>expiresOn = bucketStart + BucketMinutes + LifetimeHours</c> (13 h with the defaults) — so every URL minted
/// inside one bucket is byte-identical (the browser cache works) and has at least <c>LifetimeHours</c> left.
/// </summary>
public static class MediaSasExpiry
{
    /// <summary>The start of the bucket <paramref name="now"/> falls in (UTC).</summary>
    /// <param name="now">The current instant.</param>
    /// <param name="options">The bucketing options.</param>
    /// <returns>The bucket start.</returns>
    public static DateTimeOffset BucketStart(DateTimeOffset now, MediaSasOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);

        var bucket = TimeSpan.FromMinutes(Math.Max(1, options.BucketMinutes));
        var utcTicks = now.UtcTicks;
        return new DateTimeOffset(utcTicks - (utcTicks % bucket.Ticks), TimeSpan.Zero);
    }

    /// <summary>The expiry of any URL minted at <paramref name="now"/>.</summary>
    /// <param name="now">The current instant.</param>
    /// <param name="options">The bucketing options.</param>
    /// <returns>The bucketed expiry.</returns>
    public static DateTimeOffset ExpiresOn(DateTimeOffset now, MediaSasOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);

        return BucketStart(now, options)
            + TimeSpan.FromMinutes(Math.Max(1, options.BucketMinutes))
            + TimeSpan.FromHours(Math.Max(1, options.LifetimeHours));
    }
}

namespace Pulse.WebApi.Features.Media;

/// <summary>
/// Reads a stored blob back (persona-management 05, #57): the server-side half of a COPY between media scopes, used when
/// a persona is created from a template whose avatar is an organization upload, and when a persona's avatar is saved to
/// the organization library. A separate seam because <see cref="IMediaStore"/> is frozen (write + delete only); both real
/// stores implement it, and <see cref="MediaEndpoints.AddMedia"/> resolves it from the registered store.
/// </summary>
/// <remarks>
/// Never exposed over HTTP: it streams bytes inside the server, between two rows the caller has already resolved under
/// their own scope. Callers re-sniff and re-bound what they read before storing it again.
/// </remarks>
public interface IMediaBlobReader
{
    /// <summary>Opens <paramref name="blobName"/> for a forward-only read, or <c>null</c> when it does not exist.</summary>
    /// <param name="blobName">A well-formed blob name (<see cref="MediaBlobNames.IsStorable"/>).</param>
    /// <param name="cancellationToken">Cancels the open.</param>
    /// <returns>The stream (the caller disposes it), or <c>null</c> when the blob is missing or the name is malformed.</returns>
    Task<Stream?> OpenReadAsync(string blobName, CancellationToken cancellationToken);
}

/// <summary>
/// The <see cref="IMediaBlobReader"/> used when the registered store cannot read (no store configured, or a store that
/// does not implement the seam): every blob reads as missing, so a copy degrades to "no avatar" plus a warning.
/// </summary>
public sealed class UnreadableMediaBlobReader : IMediaBlobReader
{
    /// <inheritdoc />
    public Task<Stream?> OpenReadAsync(string blobName, CancellationToken cancellationToken) => Task.FromResult<Stream?>(null);
}

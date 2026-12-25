namespace Pulse.WebApi.Features.Press.Contracts;

/// <summary>
/// Whether each release publish in this unit of work asked for a cross-post, as the funnel resolved it (press-room story 12,
/// #748, cold review W-1). Scoped. <c>ReleaseKindDescriptor.PublishTelemetryPayload</c> notes the funnel's
/// <c>PublishTelemetryFacts.PairedPostRequested</c> for EVERY release publish (participant or staff, call options or the
/// persisted ones replayed by the runner), and <c>PressReleaseObserver</c> (Press.Evaluation) reads it in the same scope after the side
/// effects ran. A staff publish's <c>content_published</c> payload does not say, so without this a staff publish or
/// schedule would record no cross-post outcome.
/// </summary>
/// <remarks>
/// In memory only, never persisted. A note left by a publish whose save then lost a race is harmless: the observer is only
/// called for a publish that committed, and the next publish of the same item overwrites it.
/// </remarks>
public sealed class ReleaseCrossPostRequests
{
    private readonly Dictionary<Guid, bool> _requested = [];

    /// <summary>Notes what the funnel resolved for <paramref name="itemId"/>'s publish.</summary>
    /// <param name="itemId">The release.</param>
    /// <param name="requested">Whether the resolved options ask for a paired post.</param>
    public void Note(Guid itemId, bool requested) => _requested[itemId] = requested;

    /// <summary>What was noted for <paramref name="itemId"/>, or null when nothing was.</summary>
    /// <param name="itemId">The release.</param>
    /// <returns>Whether the publish asked for a cross-post, or null.</returns>
    public bool? Requested(Guid itemId) => _requested.TryGetValue(itemId, out var requested) ? requested : null;
}

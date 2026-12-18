namespace Pulse.WebApi.Features.Weather.Delivery;

using System.Collections.Concurrent;

/// <summary>
/// One lock per exercise around the weather alert lifecycle's "read the active alerts, then clear and raise" (story 04 gate-1
/// M-2), so two lifecycle steps of one exercise on this host never interleave: one cannot clear an alert the other is about
/// to keep, and two cannot both raise. Singleton; one small semaphore per exercise that has had a weather lifecycle step.
/// </summary>
/// <remarks>
/// It is deliberately NOT <c>AlertAnnouncementGate</c>: the alert source takes that gate inside every clear and raise, so
/// holding it around a reconcile would deadlock. Across app instances the funnel's version token already serializes changes
/// to one item; a filtered unique index on active weather alerts per source content id would close the remaining
/// multi-instance window (needs a migration; recorded as a follow-up in the story). The dictionary grows by one small
/// semaphore per exercise that has had a weather step on this host and is never pruned: bounded by the exercises a host
/// serves, so accepted.
/// </remarks>
public sealed class WeatherAlertLifecycleGate
{
    private readonly ConcurrentDictionary<Guid, SemaphoreSlim> _gates = new();

    /// <summary>
    /// How long a lifecycle step waits for the gate before it is skipped (logged at Error and reported, cold-review L-1),
    /// so a hung alert source can never block an exercise's lifecycle for good. 30 seconds by default.
    /// </summary>
    public TimeSpan WaitTimeout { get; init; } = TimeSpan.FromSeconds(30);

    /// <summary>The exercise's gate.</summary>
    /// <param name="exerciseId">The exercise.</param>
    /// <returns>Its semaphore (count 1).</returns>
    public SemaphoreSlim For(Guid exerciseId) => _gates.GetOrAdd(exerciseId, _ => new SemaphoreSlim(1, 1));
}

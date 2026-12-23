namespace Pulse.WebApi.Features.Channels.Contracts;

using Pulse.WebApi.Data.Entities;

/// <summary>
/// FC-7, an optional check the funnel runs BEFORE <c>PublishAsync</c> / <c>ScheduleAsync</c> changes state
/// (registry and default pass-through in channels-foundation story 04). <see cref="ContentPublishGateDecision.Hold"/>
/// is a 409 <c>held</c> with state unchanged. A channel gate that needs a participant paper trail (press's
/// <c>IReleaseApprovalGate</c>) stays channel-owned and calls the funnel only after it passes.
/// </summary>
/// <remarks>
/// Zero or more gates may be registered. The funnel evaluates them in registration order; the FIRST
/// <see cref="ContentPublishGateDecision.Hold"/> wins (later gates are not asked), and when all allow, every non-null
/// <see cref="ContentPublishGateDecision.AuditNote"/> is kept, in order, in <c>payload.gateNote</c>. The <c>item</c> is
/// the funnel's tracked instance: read-only.
/// <para>
/// <b>A gate must have no side effects.</b> An <c>Allow</c> is not the final word: on a publish the funnel still re-checks
/// the item's outlet and stored payload AFTER every gate has allowed (channels-foundation story 05), and the save can lose
/// a concurrency race, so the action may still be refused or conflict. A gate that writes, notifies or reserves anything
/// on <c>Allow</c> would leave that behind for a publish that never happened; do it in an observer after commit instead.
/// </para>
/// </remarks>
public interface IContentPublishGate
{
    /// <summary>Decides whether the action may proceed.</summary>
    /// <param name="item">The item about to change state.</param>
    /// <param name="context">The action and who is taking it.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Allow (with an optional audit note) or Hold (with a reason).</returns>
    Task<ContentPublishGateDecision> EvaluateAsync(
        ContentItem item, PublishContext context, CancellationToken cancellationToken = default);
}

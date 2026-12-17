namespace Pulse.WebApi.Features.Channels.Contracts;

using Pulse.WebApi.Data.Entities;

/// <summary>
/// An optional check the funnel runs BEFORE <c>RestoreAsync</c> (retracted → published) changes state (weather-source story
/// 13 cold review, an additive F04 seam). <see cref="ContentPublishGateDecision.Hold"/> is a 409 <c>held</c> with the item
/// still retracted, exactly like an <see cref="IContentPublishGate"/> hold on publish.
/// </summary>
/// <remarks>
/// <para>
/// <b>Additive and default-off.</b> Zero restore gates are registered by the foundation, so restore behaves exactly as before
/// for every kind that registers none. A restore gate decides only for the kinds it owns and allows every other one. It is a
/// SEPARATE seam from <see cref="IContentPublishGate"/> on purpose: a restore puts back what was already published (FC-2), so
/// the publish gates (a decision about first publication, such as press approval) are still not replayed on it.
/// </para>
/// <para>
/// Gates run in registration order; the FIRST hold wins (later gates are not asked). Audit notes on allow are not recorded
/// (a restore has no <c>gateNote</c>). The <c>item</c> is the funnel's tracked instance: read-only. The context's
/// <see cref="PublishContext.Action"/> is <see cref="PublishContext.Restore"/>.
/// </para>
/// </remarks>
public interface IContentRestoreGate
{
    /// <summary>Decides whether the restore may proceed.</summary>
    /// <param name="item">The retracted item about to be restored.</param>
    /// <param name="context">The action (<see cref="PublishContext.Restore"/>) and who is taking it.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Allow, or Hold (with a readable reason).</returns>
    Task<ContentPublishGateDecision> EvaluateRestoreAsync(
        ContentItem item, PublishContext context, CancellationToken cancellationToken = default);
}

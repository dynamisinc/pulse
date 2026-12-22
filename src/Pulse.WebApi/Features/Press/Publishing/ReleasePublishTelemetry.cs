namespace Pulse.WebApi.Features.Press.Publishing;

using System.Globalization;
using System.Text.Json.Nodes;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Kind;

/// <summary>
/// The PC-5 payload of <c>press_release</c> (press-room story 05, #741; PRS-022, XC-004). The event itself is the funnel's
/// (F04 emits it instead of <c>content_published</c> for a participant release, never both): the release descriptor hands
/// this payload to the funnel through <see cref="IContentKindDescriptor.PublishTelemetryPayload"/>, so a publish-now and an
/// embargo the scheduled runner releases (F05) carry the same shape, in the same unit of work as the publish.
/// </summary>
/// <remarks>
/// <para>
/// <b>Keys</b> are exactly <see cref="PressTelemetry.Release"/>'s: <c>kind</c> (always <c>release</c>), <c>inputPath</c>,
/// <c>crossPost</c> (the resolved options asked for a paired post), <c>embargoed</c> (the EMBARGO released it: it was
/// <c>scheduled</c> and the call left the options to the persisted schedule, as the F05 runner does), <c>embargoBrokenEarly</c>
/// (it was <c>scheduled</c> and a human published it now, with options of their own, as story 05's publish verb always
/// does), <c>approvalRequired</c> (the stored <c>payload.approval.required</c>, which story 06 owns; false when unset),
/// <c>draftStartedScenarioTime</c> (the item's creation, scenario time), <c>draftToPublishSec</c> (scenario seconds from
/// creation to this publish, never negative), <c>revisionCountAtPublish</c> and <c>orgPersonaId</c>.
/// </para>
/// <para>
/// <b>Nothing participant-authored</b>: no headline, body, contact or cross-post text (XC-004 payloads stay ids and facts).
/// </para>
/// </remarks>
public static class ReleasePublishTelemetry
{
    /// <summary>Builds the PC-5 payload for a release that has just been published.</summary>
    /// <param name="item">The release AFTER the publish (status, publish instant and revision count stamped).</param>
    /// <param name="facts">The funnel's facts about the publish.</param>
    /// <param name="approvedPublish">
    /// Story 06: the publish rode an approval (the publish-time gate allowed it on one), so <c>approvalRequired</c> is true.
    /// </param>
    /// <returns>The payload, or null when the stored payload no longer reads as a release (the funnel's default then).</returns>
    public static JsonObject? Payload(ContentItem item, PublishTelemetryFacts facts, bool approvedPublish = false)
    {
        ArgumentNullException.ThrowIfNull(item);
        ArgumentNullException.ThrowIfNull(facts);

        var stored = ReleasePayloadReader.TryParseObject(item.PayloadJson);
        var release = stored is null ? null : ReleasePayloadReader.Read(stored, fromStore: true, []);
        if (release is null)
        {
            return null;
        }

        var wasScheduled = string.Equals(facts.PreviousStatus, ChannelVocabulary.StatusScheduled, StringComparison.Ordinal);
        var publishedAt = item.PublishedScenarioTime ?? item.CreatedScenarioTime;
        var draftToPublish = Math.Max(0, (long)Math.Floor((publishedAt - item.CreatedScenarioTime).TotalSeconds));
        var payload = new JsonObject
        {
            ["kind"] = ChannelVocabulary.KindRelease,
            ["inputPath"] = release.InputPath,
            ["crossPost"] = facts.PairedPostRequested,
            ["embargoed"] = wasScheduled && !facts.OptionsFromCall,
            ["embargoBrokenEarly"] = wasScheduled && facts.OptionsFromCall,
            ["approvalRequired"] = approvedPublish || (ReleasePayloadReader.StoredApproval(stored) ?? false),
            ["draftStartedScenarioTime"] = item.CreatedScenarioTime.ToString("o", CultureInfo.InvariantCulture),
            ["draftToPublishSec"] = draftToPublish,
            ["revisionCountAtPublish"] = item.RevisionCount,
            ["orgPersonaId"] = release.OrgPersonaId.ToString(),
        };

        // The declared shape is the contract (pinned to pressWireContract.json): never emit a key it does not list.
        var undeclared = payload.Select(p => p.Key).Where(k => !PressTelemetry.Release.PayloadKeys.Contains(k, StringComparer.Ordinal));
        return undeclared.Any()
            ? throw new InvalidOperationException("press_release payload drifted from PressTelemetry.Release.")
            : payload;
    }
}

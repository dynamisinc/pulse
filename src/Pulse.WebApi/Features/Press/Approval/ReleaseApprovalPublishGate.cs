namespace Pulse.WebApi.Features.Press.Approval;

using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Kind;

/// <summary>
/// What a release publish in THIS request scope was allowed on (press-room story 06): an approved participant publish, or a
/// staff bypass of a pending approval. Written by <see cref="ReleaseApprovalPublishGate"/>, read by the release descriptor (the
/// <c>approvalRequired</c> fact of <c>press_release</c>) and by <see cref="ReleaseApprovalBypassObserver"/> (the Q-E5-6 audit
/// row), both of which only run for a publish that COMMITTED. Request-scoped memory only: a refused publish leaves nothing
/// behind once the scope ends, so the gate stays side-effect free. Scoped.
/// </summary>
public sealed class PressApprovalPublishLedger
{
    private readonly HashSet<Guid> _approved = [];
    private readonly Dictionary<Guid, PressPendingBypass> _bypasses = [];

    /// <summary>Clears what an earlier evaluation of <paramref name="releaseId"/> in this scope recorded.</summary>
    /// <param name="releaseId">The release.</param>
    public void Forget(Guid releaseId)
    {
        _approved.Remove(releaseId);
        _bypasses.Remove(releaseId);
    }

    /// <summary>Records that a participant publish of <paramref name="releaseId"/> rides a valid approval.</summary>
    /// <param name="releaseId">The release.</param>
    public void MarkApproved(Guid releaseId) => _approved.Add(releaseId);

    /// <summary>Whether a participant publish of <paramref name="releaseId"/> rides a valid approval.</summary>
    /// <param name="releaseId">The release.</param>
    /// <returns>True when the gate allowed it on an approval.</returns>
    public bool IsApproved(Guid releaseId) => _approved.Contains(releaseId);

    /// <summary>Records that a staff publish of <paramref name="releaseId"/> bypasses pending <paramref name="approvalId"/>.</summary>
    /// <param name="releaseId">The release.</param>
    /// <param name="approvalId">The pending approval.</param>
    /// <param name="actingHumanId">The staff human publishing.</param>
    public void RecordBypass(Guid releaseId, Guid approvalId, string actingHumanId) =>
        _bypasses[releaseId] = new PressPendingBypass(approvalId, actingHumanId);

    /// <summary>Takes (and clears) the bypass recorded for <paramref name="releaseId"/>, if any.</summary>
    /// <param name="releaseId">The release.</param>
    /// <returns>The bypass, or null.</returns>
    public PressPendingBypass? TakeBypass(Guid releaseId) => _bypasses.Remove(releaseId, out var bypass) ? bypass : null;
}

/// <summary>A staff bypass of a pending approval, as the gate saw it.</summary>
/// <param name="ApprovalId">The pending approval.</param>
/// <param name="ActingHumanId">The staff human.</param>
public sealed record PressPendingBypass(Guid ApprovalId, string ActingHumanId);

/// <summary>
/// The approval check at PUBLISH time (press-room story 06; F04's <see cref="IContentPublishGate"/>), so it also runs when the
/// F05 runner releases an embargo (the release approval gate, <c>IReleaseApprovalGate</c>, runs only when a human confirms).
/// </summary>
/// <remarks>
/// <para>
/// <b>Participant caller</b> (a press route, or the runner acting as the participant who scheduled): an org that does not
/// require approval is allowed (an open request of it has lapsed; Gate-1 W-1). Otherwise a pending release is held; a release
/// whose approval covers this action (latest row <c>approved</c>, content fingerprint unchanged, and the action consistent with
/// the approved intent, see below) is allowed; anything else is held. So an approval that no longer stands (an edit, an embargo
/// cancel, approval switched on after scheduling, a different time or cross-post) never lets the runner publish; the runner
/// returns such an item to draft with a staff-visible error.
/// </para>
/// <para>
/// <b>What this gate can check of the intent (cold review CR-2).</b> The funnel does not show a gate the call's publish options.
/// For the RUNNER's publish of a scheduled release it compares everything: the scheduled instant and the persisted cross-post
/// (decision and exact text) against the approved intent. For a schedule it requires an approved schedule. For a publish of a
/// draft it requires an approved publish, or an approved schedule (approve applies a lapsed embargo as a publish now); the exact
/// time and cross-post of those two are checked before the funnel by <see cref="ReleaseApprovalGate"/> (the author's verbs) or
/// are the approved intent itself (approve's apply).
/// </para>
/// <para>
/// <b>Staff, inject or engine caller</b>: always allowed (controller authority, Q-E5-6); a publish of a PENDING release is
/// <c>Allow("controller bypass of pending approval")</c>, which F04 records as <c>payload.gateNote</c>.
/// </para>
/// <para>
/// <b>No side effects</b> (F05: gates run before the payload re-check, and the save can still lose a race). Nothing is written
/// here; the bypass audit row and the approval's closure are written by <see cref="ReleaseApprovalBypassObserver"/> after the
/// publish commits, from what this gate left in the request-scoped <see cref="PressApprovalPublishLedger"/>.
/// </para>
/// </remarks>
public sealed partial class ReleaseApprovalPublishGate : IContentPublishGate
{
    /// <summary>
    /// The hold reason while a release waits for an approver. Worded for the funnel's 409 and the F05 runner's staff-only
    /// <c>lastError</c>, where staff read it.
    /// </summary>
    public const string PendingReason =
        "Not published: this release is waiting for approval. A staff publish bypasses the approval and is audited.";

    /// <summary>
    /// What a PARTICIPANT reads instead of <see cref="PendingReason"/> (Gate-1 S-7): the participant world never hears of the
    /// staff bypass. Story 05's publish path swaps it in on any 409 it answers.
    /// </summary>
    public const string ParticipantPendingReason = "Not published: this release is waiting for approval.";

    /// <summary>The participant-safe form of a funnel hold reason (only <see cref="PendingReason"/> names staff).</summary>
    /// <param name="reason">The funnel's reason.</param>
    /// <returns>The reason a participant may read.</returns>
    public static string ParticipantSafe(string reason) =>
        string.Equals(reason, PendingReason, StringComparison.Ordinal) ? ParticipantPendingReason : reason;

    /// <summary>
    /// The hold reason when the org requires approval and no approval covers the release as it is now (none was given, the
    /// content changed after it, or the embargo it carried was cancelled). Worded for the 409 and the runner's <c>lastError</c>.
    /// </summary>
    public const string ApprovalRequiredReason =
        "Not published: approval is required for this organization's releases and no approval covers this content, timing " +
        "and cross-post. The author must submit it for approval again.";

    private readonly PulseDbContext _db;
    private readonly PressReleaseTrail _trail;
    private readonly PressApprovalSettingsService _settings;
    private readonly PressApprovalPublishLedger _ledger;
    private readonly ILogger<ReleaseApprovalPublishGate> _logger;

    /// <summary>Creates the gate.</summary>
    /// <param name="db">The exercise-scoped unit of work (read only).</param>
    /// <param name="trail">The release audit trail.</param>
    /// <param name="settings">The approval routing.</param>
    /// <param name="ledger">The request-scoped publish ledger.</param>
    /// <param name="logger">Diagnostics.</param>
    public ReleaseApprovalPublishGate(
        PulseDbContext db,
        PressReleaseTrail trail,
        PressApprovalSettingsService settings,
        PressApprovalPublishLedger ledger,
        ILogger<ReleaseApprovalPublishGate> logger)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(trail);
        ArgumentNullException.ThrowIfNull(settings);
        ArgumentNullException.ThrowIfNull(ledger);
        ArgumentNullException.ThrowIfNull(logger);
        _db = db;
        _trail = trail;
        _settings = settings;
        _ledger = ledger;
        _logger = logger;
    }

    /// <inheritdoc />
    public async Task<ContentPublishGateDecision> EvaluateAsync(
        ContentItem item, PublishContext context, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);
        ArgumentNullException.ThrowIfNull(context);

        if (!string.Equals(item.Kind, ChannelVocabulary.KindRelease, StringComparison.Ordinal))
        {
            return ContentPublishGateDecision.Allow();
        }

        _ledger.Forget(item.Id);
        var latest = await _trail.LatestAsync(item.Id, cancellationToken);
        var pending = latest is { Kind: PressApprovalVocabulary.KindApprovalRequested, ApprovalId: { } };

        var org = ReleasePayloadReader.TryParseObject(item.PayloadJson) is { } payload
            && ReleasePayloadReader.Read(payload, fromStore: true, []) is { } release
                ? release.OrgPersonaId
                : (Guid?)null;
        if (org is null)
        {
            // Unreadable payload: the funnel's payload re-check refuses it; this gate has nothing to add.
            return ContentPublishGateDecision.Allow();
        }

        if (!await _settings.IsApprovalRequiredAsync(org.Value, cancellationToken))
        {
            // Not required: nothing holds, and an open request of this org has lapsed (Gate-1 W-1; no bypass to audit).
            return ContentPublishGateDecision.Allow();
        }

        if (!string.Equals(context.Origin, ChannelVocabulary.OriginParticipant, StringComparison.Ordinal))
        {
            if (!pending)
            {
                return ContentPublishGateDecision.Allow();
            }

            if (string.Equals(context.Action, PublishContext.Publish, StringComparison.Ordinal))
            {
                _ledger.RecordBypass(item.Id, latest!.ApprovalId!.Value, context.ActingHumanId);
            }

            return ContentPublishGateDecision.Allow(PressApprovalVocabulary.ControllerBypassNote);
        }

        if (pending)
        {
            return ContentPublishGateDecision.Hold(PendingReason);
        }

        if (latest is { Kind: PressApprovalVocabulary.KindApproved, Fingerprint: { } approved }
            && string.Equals(approved, await ReleaseContentSnapshot.FingerprintAsync(_db, item, cancellationToken), StringComparison.Ordinal)
            && IntentConsistent(latest, item, context))
        {
            _ledger.MarkApproved(item.Id);
            return ContentPublishGateDecision.Allow();
        }

        LogHeldWithoutApproval(item.Id, context.Action);
        return ContentPublishGateDecision.Hold(ApprovalRequiredReason);
    }

    /// <summary>Whether this action is consistent with the approved intent, as far as a gate can see (class remarks).</summary>
    private static bool IntentConsistent(PressReleaseEvent approved, ContentItem item, PublishContext context)
    {
        var terms = ReleaseIntentTerms.FromStored(PressApprovalJson.Read<StoredIntent>(approved.IntentJson), item.Headline);
        if (terms is null)
        {
            return false;
        }

        if (string.Equals(context.Action, PublishContext.Schedule, StringComparison.Ordinal))
        {
            return terms.Action == ReleaseApprovalIntent.ActionSchedule;
        }

        if (string.Equals(item.Status, ChannelVocabulary.StatusScheduled, StringComparison.Ordinal))
        {
            // The runner: the scheduled instant and the persisted cross-post must be exactly the approved ones.
            var scheduled = ReleaseIntentTerms.FromScheduled(item);
            return scheduled is not null
                && terms.Action == ReleaseApprovalIntent.ActionSchedule
                && terms.Embargo == scheduled.Embargo
                && terms.CrossPost == scheduled.CrossPost
                && string.Equals(terms.CrossPostText, scheduled.CrossPostText, StringComparison.Ordinal);
        }

        return true;
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "A participant {Action} of release {ReleaseId} was held at the funnel: approval is required and none stands.")]
    private partial void LogHeldWithoutApproval(Guid releaseId, string action);
}

namespace Pulse.WebApi.Features.Press.Evaluation;

using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;

/// <summary>
/// Which telemetry events each E5 action declares (press-room story 12, #748; XC-004, PC-5). The completeness guard
/// (<c>PressTelemetryCompletenessTests</c>) drives every action and fails when one completes without exactly these
/// events, emits a type not listed, or emits <c>content_published</c> for a participant release (FC-6: <c>press_release</c>
/// only). The PC-5 types are <see cref="PressTelemetry"/>'s; the rest are the F04 funnel's own event for the same state
/// change (FC-6), which E5 does not re-emit.
/// </summary>
public static class PressActionEvents
{
    /// <summary>Create a draft (story 04).</summary>
    public const string CreateDraft = "create_draft";

    /// <summary>Set an embargo (story 05, schedule).</summary>
    public const string SetEmbargo = "set_embargo";

    /// <summary>Cancel an embargo (story 05, unschedule).</summary>
    public const string CancelEmbargo = "cancel_embargo";

    /// <summary>Publish now (story 05), or the embargo releasing it (F05 runner), with no cross-post asked for.</summary>
    public const string Publish = "publish";

    /// <summary>
    /// A publish (now, or the embargo releasing it) that asked for a cross-post: the funnel's <c>press_release</c> plus story
    /// 12's <c>press_crosspost_outcome</c> (posted, skipped or failed), on both paths.
    /// </summary>
    public const string PublishWithCrossPost = "publish_with_cross_post";

    /// <summary>
    /// The embargo came due and the runner's publish was refused (F05): the release goes back to draft. Only the funnel's
    /// <c>content_schedule_failed</c>; no <c>press_*</c> event.
    /// </summary>
    public const string EmbargoRefused = "embargo_refused";

    /// <summary>Revise a published release as an update (story 05).</summary>
    public const string Revise = "revise";

    /// <summary>Autosave a draft (story 04). Declares NO event: the edit timeline is the <c>ContentItemRevision</c> rows.</summary>
    public const string Autosave = "autosave";

    /// <summary>Request approval (story 06).</summary>
    public const string RequestApproval = "request_approval";

    /// <summary>Approve a release (story 06).</summary>
    public const string Approve = "approve";

    /// <summary>
    /// Approve a release whose held publish asked for a cross-post (story 06): the approval, the funnel's <c>press_release</c>,
    /// and story 12's <c>press_crosspost_outcome</c>, mirroring <see cref="PublishWithCrossPost"/>.
    /// </summary>
    public const string ApproveWithCrossPost = "approve_with_cross_post";

    /// <summary>
    /// Approve a release whose held action was a SCHEDULE (story 06): the approval, then the embargo it sets, as a schedule
    /// does (the funnel's <c>content_scheduled</c> next to <c>press_embargo_set</c>). The publish comes later, from the runner.
    /// Only while the embargo time is still in the future: approving a schedule whose time has lapsed publishes now, which is
    /// <see cref="Approve"/> (or <see cref="ApproveWithCrossPost"/>).
    /// </summary>
    public const string ApproveScheduled = "approve_scheduled";

    /// <summary>Return a release with a note (story 06).</summary>
    public const string Return = "return";

    /// <summary>
    /// The declared event types per action. An approve also publishes, so its funnel publish's <c>press_release</c> is part
    /// of it.
    /// </summary>
    public static IReadOnlyDictionary<string, IReadOnlyList<string>> Declared { get; } =
        new Dictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal)
        {
            [CreateDraft] = [ChannelTelemetryEventTypes.PressDraftCreated],
            [SetEmbargo] = [ContentTelemetry.ContentScheduled, ChannelTelemetryEventTypes.PressEmbargoSet],
            [CancelEmbargo] = [ContentTelemetry.ContentScheduled, ChannelTelemetryEventTypes.PressEmbargoCancelled],
            [Publish] = [ContentTelemetry.PressRelease],
            [PublishWithCrossPost] = [ContentTelemetry.PressRelease, PressTelemetry.CrossPostOutcomeEventType],
            [EmbargoRefused] = [ChannelTelemetryEventTypes.ContentScheduleFailed],
            [Revise] = [ChannelTelemetryEventTypes.ContentRevised],
            [Autosave] = [],
            [RequestApproval] = [ChannelTelemetryEventTypes.PressApprovalRequested],
            [Approve] = [ChannelTelemetryEventTypes.PressApprovalApproved, ContentTelemetry.PressRelease],
            [ApproveWithCrossPost] =
                [ChannelTelemetryEventTypes.PressApprovalApproved, ContentTelemetry.PressRelease, PressTelemetry.CrossPostOutcomeEventType],
            [ApproveScheduled] =
                [ChannelTelemetryEventTypes.PressApprovalApproved, ContentTelemetry.ContentScheduled, ChannelTelemetryEventTypes.PressEmbargoSet],
            [Return] = [ChannelTelemetryEventTypes.PressApprovalReturned],
        };

    /// <summary>The embargo event types the evaluator read model folds into a release's embargo trail.</summary>
    public static IReadOnlyList<string> EmbargoEventTypes { get; } =
        [ChannelTelemetryEventTypes.PressEmbargoSet, ChannelTelemetryEventTypes.PressEmbargoCancelled];

    /// <summary>The approval event types (story 06) the evaluator read model folds into a release's approval trail.</summary>
    public static IReadOnlyList<string> ApprovalEventTypes { get; } =
    [
        ChannelTelemetryEventTypes.PressApprovalRequested, ChannelTelemetryEventTypes.PressApprovalApproved,
        ChannelTelemetryEventTypes.PressApprovalReturned,
    ];
}

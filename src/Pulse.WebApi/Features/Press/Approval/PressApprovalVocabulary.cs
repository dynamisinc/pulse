namespace Pulse.WebApi.Features.Press.Approval;

using Pulse.WebApi.Data.Entities;

/// <summary>
/// The approval gate's stored and wire literals (press-room story 06, #742). Every value is a lowercase string, the same on
/// the <c>PressReleaseEvent</c> rows and in the DTOs.
/// </summary>
public static class PressApprovalVocabulary
{
    /// <summary>Row kind: the author confirmed a publish or schedule and the release was held for approval.</summary>
    public const string KindApprovalRequested = "approval_requested";

    /// <summary>Row kind: an approver approved; the release then publishes (or embargoes) as the author.</summary>
    public const string KindApproved = "approved";

    /// <summary>Row kind: an approver returned the release to the author with a note (D4-007).</summary>
    public const string KindReturned = "returned";

    /// <summary>Row kind: an embargo was cancelled (D4-002 sign-off #2); closes an approval the embargo carried.</summary>
    public const string KindEmbargoCancelled = "embargo_cancelled";

    /// <summary>Row kind: staff published a pending release, bypassing the approval (Q-E5-6); closes the approval.</summary>
    public const string KindBypassed = "bypassed";

    /// <summary>
    /// Row kind: an open request lapsed because its org no longer requires approval (the exercise switch turned off or the
    /// org exempted; Gate-1 W-1). Written by the settings save that caused it; closes the approval.
    /// </summary>
    public const string KindClosed = "closed";

    /// <summary>Every row kind, in lifecycle order.</summary>
    public static IReadOnlyList<string> Kinds { get; } =
        [KindApprovalRequested, KindApproved, KindReturned, KindEmbargoCancelled, KindBypassed, KindClosed];

    /// <summary>Actor kind: a participant acting through the participant routes.</summary>
    public const string ActorParticipant = "participant";

    /// <summary>
    /// Actor kind: a controller playing a participant role (C-1): the participant session's person also holds a controller
    /// enrollment in the exercise. Recorded on the row (staff audit only); never on a participant DTO.
    /// </summary>
    public const string ActorController = "controller";

    /// <summary>Actor kind: a staff action through a staff route (the Q-E5-6 bypass).</summary>
    public const string ActorStaff = "staff";

    /// <summary>
    /// Actor kind: the system, not a human (re-review WR-1): a lapse the release approval gate records when an author confirms
    /// a release whose open request no longer needs approval. Its <c>ActingHumanId</c> is <see cref="SystemActingHumanId"/>.
    /// </summary>
    public const string ActorSystem = "system";

    /// <summary>The sentinel acting-human id of an <see cref="ActorSystem"/> row (no human; the staff audit shows no name).</summary>
    public const string SystemActingHumanId = "system";

    /// <summary>The note on a lapse row the gate records (staff audit only; participant views carry a note on returns only).</summary>
    public const string LapsedNote = "Lapsed: approval no longer required";

    /// <summary>The approval summary status while waiting.</summary>
    public const string StatusPending = "pending";

    /// <summary>The approval summary status once approved.</summary>
    public const string StatusApproved = "approved";

    /// <summary>The approval summary status once returned.</summary>
    public const string StatusReturned = "returned";

    /// <summary>The approval summary status once staff bypassed it.</summary>
    public const string StatusBypassed = "bypassed";

    /// <summary>The approval summary status once an embargo cancel closed it (and, on participant DTOs, a staff bypass).</summary>
    public const string StatusClosed = "closed";

    /// <summary>
    /// The participant audit kind a <see cref="KindBypassed"/> or <see cref="KindClosed"/> row is shown as (Gate-1 S-3): an
    /// in-fiction "closed", with no actor. Only the staff audit shows <c>bypassed</c> (Q-E5-6 product follow-up).
    /// </summary>
    public const string AuditKindClosed = "closed";

    /// <summary>The audit note F04 records as <c>payload.gateNote</c> on a staff publish of a pending release (Q-E5-6).</summary>
    public const string ControllerBypassNote = "controller bypass of pending approval";

    /// <summary>The diff run op for unchanged text.</summary>
    public const string DiffEqual = "equal";

    /// <summary>The diff run op for text only in the baseline.</summary>
    public const string DiffRemoved = "removed";

    /// <summary>The diff run op for text only in the current release.</summary>
    public const string DiffAdded = "added";

    /// <summary>The longest return note (plain text, after sanitizing and trimming).</summary>
    public const int MaxNoteLength = 2000;

    /// <summary>The longest stored row kind.</summary>
    public const int MaxKindLength = 32;

    /// <summary>The longest stored actor kind.</summary>
    public const int MaxActorKindLength = 16;

    /// <summary>The most per-org overrides one settings row holds.</summary>
    public const int MaxOrgOverrides = 200;

    /// <summary>The most embargo-cancel notices the inbox returns (newest first).</summary>
    public const int MaxInboxNotices = 20;

    /// <summary>The most pending approvals the inbox returns (oldest request first).</summary>
    public const int MaxInboxItems = 100;

    /// <summary>The participant-world enrollment roles an approver route may name (C-1: the approver is participant paper).</summary>
    public static IReadOnlyList<string> ApproverRoles { get; } = [EnrollmentRoles.Participant, EnrollmentRoles.Pio];
}

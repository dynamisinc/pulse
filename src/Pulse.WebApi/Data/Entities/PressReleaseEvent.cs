namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// One row of a press release's append-only audit trail (press-room story 06, #742; PRS-021, D4-002, D4-007, EVL-010): an
/// approval request, its approval or return, a staff bypass (Q-E5-6), or a cancelled embargo. Migration M2
/// (<c>Channels_M2_PressApproval</c>).
/// </summary>
/// <remarks>
/// <para>
/// <b>Append-only.</b> A row is never edited; a later row supersedes it (the latest approval-lifecycle row decides a
/// release's approval phase). <see cref="IExerciseScoped"/> and <see cref="ISoftDeletable"/>: the central filter scopes every
/// read to the resolved exercise and hides soft-deleted rows; the release reference is a SAME-EXERCISE composite foreign key.
/// </para>
/// <para>
/// <b>Two worlds.</b> Wall clock, acting human ids, <see cref="ActorKind"/>, routing and intent are staff-world facts.
/// Participant DTOs read only the kind, the scenario time, a display name and the return note.
/// </para>
/// <para>
/// <b>EVL-010.</b> A decision row (approved / returned / bypassed) copies the request's scenario and wall times and requesting
/// human, so approval latency is one row's arithmetic, separate from release latency.
/// </para>
/// </remarks>
public sealed class PressReleaseEvent : IExerciseScoped, ISoftDeletable
{
    /// <summary>Bound of <see cref="Kind"/>.</summary>
    public const int MaxKindLength = 32;

    /// <summary>Bound of <see cref="ActorKind"/>.</summary>
    public const int MaxActorKindLength = 16;

    /// <summary>Bound of <see cref="Note"/>.</summary>
    public const int MaxNoteLength = 2000;

    /// <summary>Bound of <see cref="Fingerprint"/> (a SHA-256, lowercase hex).</summary>
    public const int FingerprintLength = 64;

    /// <summary>Primary key.</summary>
    public Guid Id { get; set; }

    /// <summary>The owning exercise run (COR-001). Non-nullable; the write-guard rejects <see cref="Guid.Empty"/>.</summary>
    public Guid ExerciseId { get; set; }

    /// <summary>The release (a <c>release</c>-kind content item), in the same exercise.</summary>
    public Guid ContentItemId { get; set; }

    /// <summary>
    /// The approval this row belongs to: the <c>approval_requested</c> row's own id (on that row too), or null for a row
    /// outside an approval (an embargo cancel).
    /// </summary>
    public Guid? ApprovalId { get; set; }

    /// <summary>
    /// The row's 1-based position in its release's trail. <c>(ExerciseId, ContentItemId, Sequence)</c> is unique, so the
    /// latest row is unambiguous and two concurrent decisions on one release cannot both land: the second write collides.
    /// </summary>
    public int Sequence { get; set; }

    /// <summary><c>approval_requested</c>, <c>approved</c>, <c>returned</c>, <c>embargo_cancelled</c> or <c>bypassed</c>.</summary>
    public required string Kind { get; set; }

    /// <summary>The organization persona the release is issued as (a logical reference).</summary>
    public Guid OrgPersonaId { get; set; }

    /// <summary>The human who acted (COR-018). Staff-only.</summary>
    public required string ActingHumanId { get; set; }

    /// <summary>
    /// <c>participant</c>, <c>controller</c> (a controller through the participant route, C-1), <c>staff</c>, or <c>system</c> (a
    /// lapse the release approval gate recorded; <see cref="ActingHumanId"/> is then the sentinel <c>"system"</c>). Staff-only.
    /// </summary>
    public required string ActorKind { get; set; }

    /// <summary>When it happened, in scenario time (COR-053).</summary>
    public required DateTimeOffset ScenarioTime { get; set; }

    /// <summary>When it happened, server wall clock. Staff/telemetry only.</summary>
    public required DateTimeOffset WallClock { get; set; }

    /// <summary>The approval's request, scenario time (null outside an approval).</summary>
    public DateTimeOffset? RequestedScenarioTime { get; set; }

    /// <summary>The approval's request, server wall clock (null outside an approval). Staff-only.</summary>
    public DateTimeOffset? RequestedWallClock { get; set; }

    /// <summary>The human who requested the approval (null outside an approval). Staff-only.</summary>
    public string? RequestedByHumanId { get; set; }

    /// <summary>The release's <c>Version</c> when the row was written (a hold and a return never change it).</summary>
    public int ReleaseVersion { get; set; }

    /// <summary>The return note (sanitized plain text), the fixed note of a system lapse row, else null.</summary>
    public string? Note { get; set; }

    /// <summary>
    /// On a request: what the author confirmed (<c>{ action, scenarioTime, crossPost, crossPostText }</c>), applied as the
    /// author on approval. Opaque JSON, read only by the approval service.
    /// </summary>
    public string? IntentJson { get; set; }

    /// <summary>On a request: the approver routing in force (<c>{ role, personaId, allowSelfApproval }</c>).</summary>
    public string? RoutingJson { get; set; }

    /// <summary>
    /// On a request or an approval: the release content (the <c>ContentItemRevision</c> snapshot shape: headline, dek, body,
    /// media, payload), the baseline of a later request's draft diff.
    /// </summary>
    public string? SnapshotJson { get; set; }

    /// <summary>On an approval: the SHA-256 of the approved content; the approval holds only while the content matches.</summary>
    public string? Fingerprint { get; set; }

    /// <inheritdoc />
    public DateTimeOffset? DeletedAt { get; set; }
}

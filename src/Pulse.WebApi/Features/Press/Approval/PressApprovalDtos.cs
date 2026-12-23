namespace Pulse.WebApi.Features.Press.Approval;

using System.Text.Json.Serialization;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Publishing;

// Press-room story 06 (#742) wire shapes. Two worlds:
//  - PARTICIPANT (the approval inbox, review, approve/return, the author-org audit): approvers and the author's org see display
//    names and scenario time only. No wall clock, no human ids, no actor kind (C-1: the gate is participant paper whoever
//    operates it), no origin, inject id or other staff field (XC-002).
//  - STAFF (the settings and the full audit): wall clock, acting human ids and the actor kind are staff-world facts.
// Requests use nullable scalars so a missing field is a readable 400, never a deserialization failure. Contracts are listed
// in docs/features/press-room/06-approval-gate-backend.md (§ Contracts) for stories 10 and 14.

/// <summary>A human as a participant sees them: a display name only (Q-E5-4).</summary>
public sealed record PressPersonRefDto
{
    /// <summary>The display name.</summary>
    [JsonPropertyName("displayName")]
    public required string DisplayName { get; init; }
}

/// <summary>What the author asked for: publish now, or embargo until a scenario time.</summary>
public sealed record PressApprovalTimingDto
{
    /// <summary><c>publish</c> or <c>schedule</c>.</summary>
    [JsonPropertyName("action")]
    public required string Action { get; init; }

    /// <summary>The requested embargo time (scenario time, ISO-8601 with offset) for a schedule, else null.</summary>
    [JsonPropertyName("scheduledScenarioTime")]
    public string? ScheduledScenarioTime { get; init; }

    /// <summary>Whether the author asked for a cross-post (additive, cold review).</summary>
    [JsonPropertyName("crossPost")]
    public bool CrossPost { get; init; }

    /// <summary>
    /// The EXACT text the cross-post would carry (the author's text, or the headline the poster uses when they gave none), or
    /// null when no cross-post was asked for (additive, cold review CR-2). Plain text: render as text.
    /// </summary>
    [JsonPropertyName("crossPostText")]
    public string? CrossPostText { get; init; }
}

/// <summary>One approval as the approver sees it in the inbox (and at the top of the review).</summary>
public sealed record PressApprovalSummaryDto
{
    /// <summary>The approval id (the request's id; a 202 hold names it).</summary>
    [JsonPropertyName("approvalId")]
    public required string ApprovalId { get; init; }

    /// <summary>The release.</summary>
    [JsonPropertyName("releaseId")]
    public required string ReleaseId { get; init; }

    /// <summary>The organization the release is issued as.</summary>
    [JsonPropertyName("orgPersonaId")]
    public required string OrgPersonaId { get; init; }

    /// <summary>The organization's name.</summary>
    [JsonPropertyName("orgName")]
    public required string OrgName { get; init; }

    /// <summary>The release headline.</summary>
    [JsonPropertyName("headline")]
    public required string Headline { get; init; }

    /// <summary>
    /// <c>pending</c>, <c>approved</c>, <c>returned</c> or <c>closed</c>. A staff bypass reads <c>closed</c> here: the
    /// participant world never sees the staff machinery (Gate-1 S-3); only the staff audit says <c>bypassed</c>.
    /// </summary>
    [JsonPropertyName("status")]
    public required string Status { get; init; }

    /// <summary>Who submitted it, or null when the name is unknown.</summary>
    [JsonPropertyName("requestedBy")]
    public PressPersonRefDto? RequestedBy { get; init; }

    /// <summary>When it was submitted, in scenario time (ISO-8601 with offset).</summary>
    [JsonPropertyName("requestedScenarioTime")]
    public required string RequestedScenarioTime { get; init; }

    /// <summary>The timing the author confirmed; applied on approval.</summary>
    [JsonPropertyName("timing")]
    public required PressApprovalTimingDto Timing { get; init; }

    /// <summary>Whether the author asked for a cross-post; made on approval.</summary>
    [JsonPropertyName("crossPost")]
    public required bool CrossPost { get; init; }

    /// <summary>
    /// The EXACT text that would be posted on approval (the author's text, or the headline fallback), or null when no cross-post
    /// was asked for (additive, cold review CR-2a). The approval covers this text: a later publish with other text needs a new
    /// approval. Plain text: render as text.
    /// </summary>
    [JsonPropertyName("crossPostText")]
    public string? CrossPostText { get; init; }

    /// <summary>The release version the request was made at.</summary>
    [JsonPropertyName("version")]
    public required int Version { get; init; }

    /// <summary>
    /// Whether THIS caller may approve it: false for the author's own release unless routing names them sole approver and
    /// the exercise allows it. Return is open to every routed approver.
    /// </summary>
    [JsonPropertyName("canApprove")]
    public required bool CanApprove { get; init; }
}

/// <summary>A wire-internal notice to approvers (D4-002 sign-off #2: an embargo was cancelled on a routed org).</summary>
public sealed record PressApprovalNoticeDto
{
    /// <summary>The audit row id.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>The notice kind (<c>embargo_cancelled</c>).</summary>
    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    /// <summary>The release.</summary>
    [JsonPropertyName("releaseId")]
    public required string ReleaseId { get; init; }

    /// <summary>The organization.</summary>
    [JsonPropertyName("orgPersonaId")]
    public required string OrgPersonaId { get; init; }

    /// <summary>The organization's name.</summary>
    [JsonPropertyName("orgName")]
    public required string OrgName { get; init; }

    /// <summary>The release headline.</summary>
    [JsonPropertyName("headline")]
    public required string Headline { get; init; }

    /// <summary>Who did it, or null when unknown.</summary>
    [JsonPropertyName("by")]
    public PressPersonRefDto? By { get; init; }

    /// <summary>When, in scenario time.</summary>
    [JsonPropertyName("scenarioTime")]
    public required string ScenarioTime { get; init; }
}

/// <summary><c>GET /api/press/approvals</c>: the caller's approval inbox (the wire-internal badge, D4-007 #3).</summary>
public sealed record PressApprovalInboxDto
{
    /// <summary>Pending approvals routed to the caller, oldest request first.</summary>
    [JsonPropertyName("pending")]
    public IReadOnlyList<PressApprovalSummaryDto> Pending { get; init; } = [];

    /// <summary>Recent embargo cancellations on the caller's routed orgs, newest first.</summary>
    [JsonPropertyName("notices")]
    public IReadOnlyList<PressApprovalNoticeDto> Notices { get; init; } = [];

    /// <summary>
    /// Whether the caller is an approver at all (additive, story 10): routed by the settings in effect, or routed for a pending
    /// request. True with an empty list is an idle approver ("Approvals (0)"); false means show nothing.
    /// </summary>
    [JsonPropertyName("isApprover")]
    public bool IsApprover { get; init; }
}

/// <summary>The release under review, participant-safe (the public payload projection; no author-only keys).</summary>
public sealed record PressApprovalReleaseDto
{
    /// <summary>The release id.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>The PC-2 state (<c>pending_approval</c> while waiting).</summary>
    [JsonPropertyName("state")]
    public required string State { get; init; }

    /// <summary>The headline.</summary>
    [JsonPropertyName("headline")]
    public required string Headline { get; init; }

    /// <summary>The sanitized rich body.</summary>
    [JsonPropertyName("bodyHtml")]
    public required string BodyHtml { get; init; }

    /// <summary>The participant payload projection (org, contact, dateline, document).</summary>
    [JsonPropertyName("payload")]
    public required ReleaseParticipantPayloadDto Payload { get; init; }

    /// <summary>The attached media, in order.</summary>
    [JsonPropertyName("media")]
    public IReadOnlyList<ContentMediaDto> Media { get; init; } = [];

    /// <summary>The current release version (send it back on approve/return to refuse a stale decision).</summary>
    [JsonPropertyName("version")]
    public required int Version { get; init; }

    /// <summary>
    /// The org's letterhead, exactly as the author view has it (logo, <c>ext.press</c> address and contact), or null when the
    /// org's newsroom cannot be read (additive, story 10).
    /// </summary>
    [JsonPropertyName("letterhead")]
    public ReleaseLetterheadDto? Letterhead { get; init; }
}

/// <summary>A before/after pair of a single text field.</summary>
public sealed record PressTextChangeDto
{
    /// <summary>The value in the baseline, or null.</summary>
    [JsonPropertyName("before")]
    public string? Before { get; init; }

    /// <summary>The value now, or null.</summary>
    [JsonPropertyName("after")]
    public string? After { get; init; }
}

/// <summary>One changed contact field.</summary>
public sealed record PressContactChangeDto
{
    /// <summary><c>name</c>, <c>title</c>, <c>phone</c> or <c>email</c>.</summary>
    [JsonPropertyName("field")]
    public required string Field { get; init; }

    /// <summary>The value in the baseline, or null.</summary>
    [JsonPropertyName("before")]
    public string? Before { get; init; }

    /// <summary>The value now, or null.</summary>
    [JsonPropertyName("after")]
    public string? After { get; init; }
}

/// <summary>A before/after pair of the attached PDF.</summary>
public sealed record PressDocumentChangeDto
{
    /// <summary>The attachment in the baseline, or null.</summary>
    [JsonPropertyName("before")]
    public ReleaseDocumentDto? Before { get; init; }

    /// <summary>The attachment now, or null.</summary>
    [JsonPropertyName("after")]
    public ReleaseDocumentDto? After { get; init; }
}

/// <summary>One run of body text in the diff.</summary>
public sealed record PressDiffRunDto
{
    /// <summary><c>equal</c>, <c>removed</c> or <c>added</c> (text, not colour, carries the meaning: NFR-001).</summary>
    [JsonPropertyName("op")]
    public required string Op { get; init; }

    /// <summary>
    /// The run's PLAIN text (markup stripped server-side). Render it as text, never as HTML (NFR-004): a run can hold any
    /// characters the author typed, including angle brackets.
    /// </summary>
    [JsonPropertyName("text")]
    public required string Text { get; init; }
}

/// <summary>What the diff is measured against: the content an approver last saw in an earlier approval.</summary>
public sealed record PressDiffBaselineDto
{
    /// <summary>The earlier approval.</summary>
    [JsonPropertyName("approvalId")]
    public required string ApprovalId { get; init; }

    /// <summary>
    /// How it ended (<c>approved</c>, <c>returned</c> or <c>closed</c>; a staff bypass or a lapse reads <c>closed</c>), or
    /// <c>pending</c> when the baseline is THIS request (the content changed since it was submitted; see
    /// <see cref="PressApprovalDetailDto.ContentChanged"/>).
    /// </summary>
    [JsonPropertyName("outcome")]
    public required string Outcome { get; init; }

    /// <summary>When it was submitted, in scenario time.</summary>
    [JsonPropertyName("scenarioTime")]
    public required string ScenarioTime { get; init; }
}

/// <summary>
/// The structured draft diff (D4-007, story 10's struck removals / shaded additions): the current release against the content
/// of the most recent earlier approval request (what an approver last saw). Null on a release's first approval.
/// </summary>
public sealed record PressReleaseDiffDto
{
    /// <summary>The baseline.</summary>
    [JsonPropertyName("baseline")]
    public required PressDiffBaselineDto Baseline { get; init; }

    /// <summary>The headline change, or null when unchanged.</summary>
    [JsonPropertyName("headline")]
    public PressTextChangeDto? Headline { get; init; }

    /// <summary>The dateline change, or null when unchanged.</summary>
    [JsonPropertyName("dateline")]
    public PressTextChangeDto? Dateline { get; init; }

    /// <summary>The changed contact fields (empty when unchanged).</summary>
    [JsonPropertyName("contact")]
    public IReadOnlyList<PressContactChangeDto> Contact { get; init; } = [];

    /// <summary>The attachment change, or null when unchanged.</summary>
    [JsonPropertyName("document")]
    public PressDocumentChangeDto? Document { get; init; }

    /// <summary>Whether the body text changed.</summary>
    [JsonPropertyName("bodyChanged")]
    public required bool BodyChanged { get; init; }

    /// <summary>The body as runs of plain text (equal / removed / added), in reading order.</summary>
    [JsonPropertyName("body")]
    public IReadOnlyList<PressDiffRunDto> Body { get; init; } = [];
}

/// <summary>One row of the release audit trail as an approver or the author's org sees it (display names, scenario time).</summary>
public sealed record PressReleaseAuditEntryDto
{
    /// <summary>The row id.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>
    /// The row kind: <c>approval_requested</c>, <c>approved</c>, <c>returned</c>, <c>embargo_cancelled</c>, or <c>closed</c>
    /// for a staff bypass (<see cref="PressApprovalVocabulary.AuditKindClosed"/>; Gate-1 S-3, Q-E5-6). The participant world
    /// never reads <c>bypassed</c>; the staff audit keeps it.
    /// </summary>
    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    /// <summary>Who, or null when the name is unknown. Always null on a <c>closed</c> row (no staff actor is shown).</summary>
    [JsonPropertyName("by")]
    public PressPersonRefDto? By { get; init; }

    /// <summary>When, in scenario time.</summary>
    [JsonPropertyName("scenarioTime")]
    public required string ScenarioTime { get; init; }

    /// <summary>The return note (a <c>returned</c> row), else null.</summary>
    [JsonPropertyName("note")]
    public string? Note { get; init; }

    /// <summary>The timing the author asked for (an <c>approval_requested</c> row), else null.</summary>
    [JsonPropertyName("timing")]
    public PressApprovalTimingDto? Timing { get; init; }
}

/// <summary><c>GET /api/press/approvals/{releaseId}</c>: the review screen's data.</summary>
public sealed record PressApprovalDetailDto
{
    /// <summary>The approval (the latest request).</summary>
    [JsonPropertyName("approval")]
    public required PressApprovalSummaryDto Approval { get; init; }

    /// <summary>The release as it is now.</summary>
    [JsonPropertyName("release")]
    public required PressApprovalReleaseDto Release { get; init; }

    /// <summary>
    /// The diff, or null. When the content changed since THIS request was submitted, it is against this request's snapshot
    /// (<see cref="ContentChanged"/>); otherwise against the most recent earlier request's (what an approver last saw); null on a
    /// first request whose content is unchanged.
    /// </summary>
    [JsonPropertyName("diff")]
    public PressReleaseDiffDto? Diff { get; init; }

    /// <summary>
    /// Whether the release's content is no longer what was submitted on this request (a staff edit or restore while pending).
    /// Approve then answers 409; return it to the author (additive, story 10).
    /// </summary>
    [JsonPropertyName("contentChanged")]
    public bool ContentChanged { get; init; }

    /// <summary>The release's audit trail, oldest first.</summary>
    [JsonPropertyName("audit")]
    public IReadOnlyList<PressReleaseAuditEntryDto> Audit { get; init; } = [];
}

/// <summary><c>POST /api/press/approvals/{releaseId}/approve</c>.</summary>
public sealed record PressApproveRequest
{
    /// <summary>Must be <c>true</c> (the approve confirm chip is a server contract, like D4-002's).</summary>
    [JsonPropertyName("confirmed")]
    public bool? Confirmed { get; init; }

    /// <summary>
    /// REQUIRED: the release version the approver reviewed (the detail's <c>release.version</c>). Missing is a 400; stale is a
    /// 409. An approval always names the content it covers (Gate-1 W-1).
    /// </summary>
    [JsonPropertyName("version")]
    public int? Version { get; init; }

    /// <summary>
    /// REQUIRED: the request the approver reviewed (the detail's <c>approval.approvalId</c>). Missing, malformed, or not a request
    /// of this release is a 400; an earlier request of this release (returned and resubmitted since) is a 409. A return does not bump the
    /// version, so only this names the timing and cross-post the approver saw.
    /// </summary>
    [JsonPropertyName("approvalId")]
    public string? ApprovalId { get; init; }
}

/// <summary><c>POST /api/press/approvals/{releaseId}/return</c>.</summary>
public sealed record PressReturnRequest
{
    /// <summary>The note to the author: required, non-empty after trimming (D4-007), plain text.</summary>
    [JsonPropertyName("note")]
    public string? Note { get; init; }

    /// <summary>Optional: the release version the approver reviewed; when sent and stale, 409.</summary>
    [JsonPropertyName("version")]
    public int? Version { get; init; }

    /// <summary>
    /// REQUIRED: the request the approver reviewed (the detail's <c>approval.approvalId</c>), as on approve. Missing, malformed,
    /// or not a request of this release is a 400; an earlier request of this release is a 409.
    /// </summary>
    [JsonPropertyName("approvalId")]
    public string? ApprovalId { get; init; }
}

/// <summary>The answer of approve and return.</summary>
public sealed record PressApprovalDecisionDto
{
    /// <summary>The approval decided.</summary>
    [JsonPropertyName("approvalId")]
    public required string ApprovalId { get; init; }

    /// <summary>The release.</summary>
    [JsonPropertyName("releaseId")]
    public required string ReleaseId { get; init; }

    /// <summary><c>approved</c> or <c>returned</c>.</summary>
    [JsonPropertyName("decision")]
    public required string Decision { get; init; }

    /// <summary>When it was decided, in scenario time.</summary>
    [JsonPropertyName("scenarioTime")]
    public required string ScenarioTime { get; init; }

    /// <summary>The release's PC-2 state afterwards (<c>published</c>, <c>scheduled</c> or <c>returned</c>).</summary>
    [JsonPropertyName("releaseState")]
    public required string ReleaseState { get; init; }

    /// <summary>The embargo time when the approval embargoed the release, else null.</summary>
    [JsonPropertyName("scheduledScenarioTime")]
    public string? ScheduledScenarioTime { get; init; }

    /// <summary>
    /// True when the author asked for an embargo whose time had already passed when the approval came: the release published
    /// at approval instead.
    /// </summary>
    [JsonPropertyName("embargoLapsed")]
    public bool EmbargoLapsed { get; init; }

    /// <summary>The cross-post outcome on approve (<c>none</c>/<c>posted</c>/<c>skipped</c>/<c>failed</c>/<c>scheduled</c>), else null.</summary>
    [JsonPropertyName("pairedPost")]
    public ReleasePairedPostStatusDto? PairedPost { get; init; }
}

/// <summary>An approver route: exactly one of a participant-world role or a persona.</summary>
public sealed record PressApproverRouteDto
{
    /// <summary>A participant-world enrollment role (<c>participant</c> or <c>pio</c>), or null.</summary>
    [JsonPropertyName("role")]
    public string? Role { get; init; }

    /// <summary>A persona id: humans whose participant enrollment plays it approve, or null.</summary>
    [JsonPropertyName("personaId")]
    public string? PersonaId { get; init; }
}

/// <summary>One org in the settings: its override and the effective result.</summary>
public sealed record PressApprovalOrgSettingDto
{
    /// <summary>The organization persona.</summary>
    [JsonPropertyName("orgPersonaId")]
    public required string OrgPersonaId { get; init; }

    /// <summary>The organization's name (the newsroom's, else the persona's).</summary>
    [JsonPropertyName("name")]
    public required string Name { get; init; }

    /// <summary>The override: true / false, or null to follow the exercise switch.</summary>
    [JsonPropertyName("required")]
    public bool? Required { get; init; }

    /// <summary>The override approver, or null to use the default.</summary>
    [JsonPropertyName("approver")]
    public PressApproverRouteDto? Approver { get; init; }

    /// <summary>Whether a release from this org is held for approval (what <c>ReleaseOrgDto.approvalRequired</c> shows).</summary>
    [JsonPropertyName("effectiveRequired")]
    public required bool EffectiveRequired { get; init; }

    /// <summary>The approver route in effect, or null.</summary>
    [JsonPropertyName("effectiveApprover")]
    public PressApproverRouteDto? EffectiveApprover { get; init; }

    /// <summary>
    /// Open approval requests of this org's releases (additive, story 14). Turning approval off for the org closes them
    /// (they lapse and the releases can publish).
    /// </summary>
    [JsonPropertyName("pendingCount")]
    public int PendingCount { get; init; }

    /// <summary>
    /// This org's participant-scheduled releases, not yet published, with no standing approval (additive, story 14): the ones the
    /// F05 runner would hold if approval is on for the org when they come due. A release whose approval was later voided by an
    /// edit is not counted here, though it would be held too.
    /// </summary>
    [JsonPropertyName("scheduledCount")]
    public int ScheduledCount { get; init; }
}

/// <summary><c>GET|PUT /api/press/settings</c> (staff, controller): the per-exercise approval routing (D4-007 sign-off #1).</summary>
public sealed record PressApprovalSettingsDto
{
    /// <summary>The exercise switch (off by default, PRS-016).</summary>
    [JsonPropertyName("enabled")]
    public required bool Enabled { get; init; }

    /// <summary>The default approver route, or null.</summary>
    [JsonPropertyName("defaultApprover")]
    public PressApproverRouteDto? DefaultApprover { get; init; }

    /// <summary>Whether an author who is the ONLY routed approver may approve their own release (default false).</summary>
    [JsonPropertyName("allowSelfApproval")]
    public required bool AllowSelfApproval { get; init; }

    /// <summary>Every publishing org (and any org with an override), by name.</summary>
    [JsonPropertyName("orgs")]
    public IReadOnlyList<PressApprovalOrgSettingDto> Orgs { get; init; } = [];

    /// <summary>The settings version (0 before the first save); a PUT echoes it (stale = 409).</summary>
    [JsonPropertyName("version")]
    public required int Version { get; init; }

    /// <summary>When the settings last changed (server wall clock, staff only), or null before the first save.</summary>
    [JsonPropertyName("updatedAt")]
    public string? UpdatedAt { get; init; }
}

/// <summary>One org override on a settings PUT.</summary>
public sealed record PressApprovalOrgSettingWrite
{
    /// <summary>The organization persona (required).</summary>
    [JsonPropertyName("orgPersonaId")]
    public string? OrgPersonaId { get; init; }

    /// <summary>true / false, or null to follow the exercise switch.</summary>
    [JsonPropertyName("required")]
    public bool? Required { get; init; }

    /// <summary>The override approver, or null for the default.</summary>
    [JsonPropertyName("approver")]
    public PressApproverRouteDto? Approver { get; init; }
}

/// <summary><c>PUT /api/press/settings</c>: a full replace. Orgs not listed have no override.</summary>
public sealed record PressApprovalSettingsWriteRequest
{
    /// <summary>The exercise switch (required).</summary>
    [JsonPropertyName("enabled")]
    public bool? Enabled { get; init; }

    /// <summary>The default approver route, or null.</summary>
    [JsonPropertyName("defaultApprover")]
    public PressApproverRouteDto? DefaultApprover { get; init; }

    /// <summary>Allow sole-approver self-approval (absent = false).</summary>
    [JsonPropertyName("allowSelfApproval")]
    public bool? AllowSelfApproval { get; init; }

    /// <summary>The per-org overrides (absent = none).</summary>
    [JsonPropertyName("orgs")]
    public IReadOnlyList<PressApprovalOrgSettingWrite>? Orgs { get; init; }

    /// <summary>The version this edit is based on (required; 0 for the first save).</summary>
    [JsonPropertyName("version")]
    public int? Version { get; init; }
}

/// <summary>One row of the full audit trail (staff: wall clock, human ids, actor kind, routing and intent).</summary>
public sealed record PressStaffAuditEntryDto
{
    /// <summary>The row id.</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>The approval it belongs to, or null (an embargo cancel with no approval).</summary>
    [JsonPropertyName("approvalId")]
    public string? ApprovalId { get; init; }

    /// <summary>The row kind.</summary>
    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    /// <summary>The organization persona.</summary>
    [JsonPropertyName("orgPersonaId")]
    public required string OrgPersonaId { get; init; }

    /// <summary>The acting human (COR-018).</summary>
    [JsonPropertyName("actingHumanId")]
    public required string ActingHumanId { get; init; }

    /// <summary>The acting human's display name, or null.</summary>
    [JsonPropertyName("actorDisplayName")]
    public string? ActorDisplayName { get; init; }

    /// <summary>
    /// <c>participant</c>, <c>controller</c> (a controller through the participant route, C-1), <c>staff</c>, or <c>system</c> (a
    /// lapse the gate recorded; <c>actingHumanId</c> is the sentinel <c>"system"</c> and <c>actorDisplayName</c> is null).
    /// </summary>
    [JsonPropertyName("actorKind")]
    public required string ActorKind { get; init; }

    /// <summary>When, scenario time.</summary>
    [JsonPropertyName("scenarioTime")]
    public required string ScenarioTime { get; init; }

    /// <summary>When, server wall clock.</summary>
    [JsonPropertyName("wallClock")]
    public required string WallClock { get; init; }

    /// <summary>The approval's request, scenario time (EVL-010), or null.</summary>
    [JsonPropertyName("requestedScenarioTime")]
    public string? RequestedScenarioTime { get; init; }

    /// <summary>The approval's request, wall clock (EVL-010), or null.</summary>
    [JsonPropertyName("requestedWallClock")]
    public string? RequestedWallClock { get; init; }

    /// <summary>The human who requested the approval, or null.</summary>
    [JsonPropertyName("requestedByHumanId")]
    public string? RequestedByHumanId { get; init; }

    /// <summary>The release version when the row was written.</summary>
    [JsonPropertyName("releaseVersion")]
    public required int ReleaseVersion { get; init; }

    /// <summary>The return note, or null.</summary>
    [JsonPropertyName("note")]
    public string? Note { get; init; }

    /// <summary>The requested timing (a request row), or null.</summary>
    [JsonPropertyName("timing")]
    public PressApprovalTimingDto? Timing { get; init; }

    /// <summary>Whether a cross-post was requested (a request row), or null.</summary>
    [JsonPropertyName("crossPost")]
    public bool? CrossPost { get; init; }

    /// <summary>The routing in force when the request was made (a request row), or null.</summary>
    [JsonPropertyName("routing")]
    public PressApproverRouteDto? Routing { get; init; }
}

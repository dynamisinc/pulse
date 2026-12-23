namespace Pulse.WebApi.Features.Press.Approval;

using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Kind;
using Pulse.WebApi.Features.Press.Outlets;
using Pulse.WebApi.Features.Press.Publishing;

/// <summary>
/// The approval routes (press-room story 06, #742; PRS-021, D4-007): the approver inbox, the review (release, draft diff,
/// audit), approve, return with a note, the author org's audit, and the staff audit. Scoped.
/// </summary>
/// <remarks>
/// <para>
/// <b>Who may act.</b> The routing snapshot stored on the request (a participant-world role or persona, C-1). A human who is
/// not routed sees nothing: the release is the one bare 404, exactly like an unknown or cross-exercise id (COR-001). Every
/// read is behind the central exercise + soft-delete filter; nothing takes an exercise id from the client.
/// </para>
/// <para>
/// <b>Approve</b> records the decision (one <c>approved</c> row + one <c>press_approval_approved</c>, committed together),
/// then applies the author's confirmed intent AS THE AUTHOR through story 05's publish path: publish now with the cross-post
/// asked for, or embargo until the confirmed time (publish now, <c>embargoLapsed</c>, when that time has passed). The approver
/// must name the version they reviewed, and the content must still be what was submitted (Gate-1 W-1); an unreadable intent is
/// refused before anything is recorded (S-2). If the funnel then refuses (a disabled outlet, a frozen world), the approval
/// STANDS; the 409 says the author can publish without a new approval only when that is true (W-3).
/// </para>
/// <para>
/// <b>Return</b> records one <c>returned</c> row with the sanitized note + one <c>press_approval_returned</c>. Neither a hold
/// nor a return changes the release (no version bump); the author's first saved edit clears <c>returned</c>.
/// </para>
/// <para>
/// <b>Two worlds (XC-002).</b> Participant DTOs carry display names and scenario time only; the staff audit adds wall clock,
/// human ids and the actor kind.
/// </para>
/// </remarks>
public sealed partial class PressApprovalService
{
    /// <summary>The name shown for an approver or author whose account is gone.</summary>
    public const string UnknownApproverName = "An approver";

    /// <summary>The 400 when the body is missing.</summary>
    public const string BodyRequiredMessage = "A request body is required.";

    /// <summary>The 400 when <c>confirmed</c> is not <c>true</c>.</summary>
    public const string ConfirmRequiredMessage = "Confirm the approval first: send confirmed: true.";

    /// <summary>The 400 when a return carries no note.</summary>
    public const string NoteRequiredMessage = "A note is required: tell the author what to change.";

    /// <summary>The 400 when a return note is too long.</summary>
    public static readonly string NoteTooLongMessage = $"The note must be at most {PressApprovalVocabulary.MaxNoteLength} characters.";

    /// <summary>The 409 when the release is no longer waiting for approval.</summary>
    public const string NotPendingMessage = "This release is no longer waiting for approval.";

    /// <summary>The 400 when an approve does not name the version the approver reviewed (Gate-1 W-1).</summary>
    public const string VersionRequiredMessage = "Send the version of the release you reviewed.";

    /// <summary>The 400 when an approve or return does not name the request the approver reviewed (a valid <c>approvalId</c>).</summary>
    public const string ApprovalIdRequiredMessage = "Send the approvalId of the request you reviewed.";

    /// <summary>
    /// The 400 when the <c>approvalId</c> names no request of this release at all (re-review SG-D): a client fault, not a race.
    /// </summary>
    public const string UnknownApprovalMessage = "That approvalId is not a request for this release.";

    /// <summary>
    /// The 409 when the request the approver reviewed is no longer the release's open one: it was returned and the author
    /// resubmitted it (perhaps with another timing or cross-post at the same version). Nothing is written.
    /// </summary>
    public const string ResubmittedMessage = "This release was resubmitted since you opened it. Review it again.";

    /// <summary>The 409 when the version sent is stale.</summary>
    public const string StaleVersionMessage = "This release has changed since you opened it. Reload it and try again.";

    /// <summary>
    /// The 409 when the content is no longer what the author submitted (an edit or restore while pending that kept the version;
    /// Gate-1 W-1). Approving it would publish content nobody submitted.
    /// </summary>
    public const string ContentChangedMessage =
        "This release has changed since it was submitted for approval. Return it to the author so they can submit it again.";

    /// <summary>
    /// The 409 when the request's stored timing cannot be read (Gate-1 S-2): approving it must never fall back to publishing
    /// now. Nothing is recorded.
    /// </summary>
    public const string IntentUnreadableMessage =
        "This request's publishing time cannot be read, so it cannot be approved. Return it to the author so they can submit it again.";

    /// <summary>The 403 when the submitter tries to approve their own release.</summary>
    public const string SelfApprovalMessage = "You submitted or wrote this release, so another approver must approve it.";

    /// <summary>
    /// Prefixes the funnel's reasons when the approval committed but the publish was refused, and the approval still covers the
    /// release as it is now (still a draft, content unchanged, no later trail row).
    /// </summary>
    public const string PublishRefusedMessage =
        "The release was approved, but it could not be published. The author can publish it without a new approval by " +
        "confirming the same timing and cross-post:";

    /// <summary>
    /// Prefixes the funnel's reasons when the approval committed but the publish was refused and the approval no longer covers
    /// the release (its content changed, it left draft, or a later row closed the approval) (Gate-1 W-3).
    /// </summary>
    public const string PublishRefusedChangedMessage =
        "The release was approved, but it could not be published, and it changed afterwards, so the approval no longer covers it:";

    private const int NoticeCandidateCap = 200;

    private readonly PulseDbContext _db;
    private readonly IExerciseContext _exerciseContext;
    private readonly PressReleaseTrail _trail;
    private readonly PressApproverDirectory _directory;
    private readonly PressApprovalSettingsService _settings;
    private readonly PressApprovalClock _clock;
    private readonly ReleaseAuthorService _authors;
    private readonly ReleasePublishService _publisher;
    private readonly ContentProjector _projector;
    private readonly ExerciseFactsReader _exerciseFacts;
    private readonly ILogger<PressApprovalService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="db">The exercise-scoped unit of work.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope.</param>
    /// <param name="trail">The release audit trail.</param>
    /// <param name="directory">Who holds the routed role or persona.</param>
    /// <param name="settings">The approval routing (for the inbox notices).</param>
    /// <param name="clock">The one clock read.</param>
    /// <param name="authors">Story 04's author service (the author org's visibility rule).</param>
    /// <param name="publisher">Story 05's publish path (applies an approved intent as the author).</param>
    /// <param name="projector">The funnel's projector (the release's media).</param>
    /// <param name="exerciseFacts">The exercise's owning organization (bounds the staff audit's staff-name read).</param>
    /// <param name="logger">Diagnostics.</param>
    public PressApprovalService(
        PulseDbContext db,
        IExerciseContext exerciseContext,
        PressReleaseTrail trail,
        PressApproverDirectory directory,
        PressApprovalSettingsService settings,
        PressApprovalClock clock,
        ReleaseAuthorService authors,
        ReleasePublishService publisher,
        ContentProjector projector,
        ExerciseFactsReader exerciseFacts,
        ILogger<PressApprovalService> logger)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(trail);
        ArgumentNullException.ThrowIfNull(directory);
        ArgumentNullException.ThrowIfNull(settings);
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(authors);
        ArgumentNullException.ThrowIfNull(publisher);
        ArgumentNullException.ThrowIfNull(projector);
        ArgumentNullException.ThrowIfNull(exerciseFacts);
        ArgumentNullException.ThrowIfNull(logger);
        _db = db;
        _exerciseContext = exerciseContext;
        _trail = trail;
        _directory = directory;
        _settings = settings;
        _clock = clock;
        _authors = authors;
        _publisher = publisher;
        _projector = projector;
        _exerciseFacts = exerciseFacts;
        _logger = logger;
    }

    /// <summary><c>GET /api/press/approvals</c>: the requests routed to the caller, and recent embargo-cancel notices.</summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The inbox (empty for a human who is routed nothing).</returns>
    public async Task<PressApprovalResult<PressApprovalInboxDto>> InboxAsync(string humanId, CancellationToken cancellationToken = default)
    {
        if (Scope() is null || string.IsNullOrWhiteSpace(humanId))
        {
            return PressApprovalResult.Refused<PressApprovalInboxDto>(PressApprovalOutcome.Unauthorized);
        }

        var identity = await _directory.DescribeAsync(humanId, cancellationToken);
        if (identity.Roles.Count == 0 && identity.PersonaIds.Count == 0)
        {
            return PressApprovalResult.Ok(new PressApprovalInboxDto());
        }

        // Open requests: a release's latest row is its request. Only the columns the inbox reads (never the content snapshot).
        var requests = await _db.PressReleaseEvents
            .AsNoTracking()
            .Where(e => e.Kind == PressApprovalVocabulary.KindApprovalRequested
                && e.Sequence == _db.PressReleaseEvents.Where(x => x.ContentItemId == e.ContentItemId).Max(x => x.Sequence))
            .Select(e => new PressReleaseEvent
            {
                Id = e.Id,
                ExerciseId = e.ExerciseId,
                ContentItemId = e.ContentItemId,
                ApprovalId = e.ApprovalId,
                Sequence = e.Sequence,
                Kind = e.Kind,
                OrgPersonaId = e.OrgPersonaId,
                ActingHumanId = e.ActingHumanId,
                ActorKind = e.ActorKind,
                ScenarioTime = e.ScenarioTime,
                WallClock = e.WallClock,
                RequestedScenarioTime = e.RequestedScenarioTime,
                RequestedWallClock = e.RequestedWallClock,
                RequestedByHumanId = e.RequestedByHumanId,
                ReleaseVersion = e.ReleaseVersion,
                IntentJson = e.IntentJson,
                RoutingJson = e.RoutingJson,
            })
            .ToListAsync(cancellationToken);
        var routed = requests
            .Select(r => (Request: r, Routing: PressApprovalJson.Read<PressApprovalRouting>(r.RoutingJson)))
            .Where(r => identity.Qualifies(r.Routing))
            .ToList();
        var routedIds = routed.Select(r => r.Request.ContentItemId).ToList();
        var drafts = await _db.ContentItems
            .AsNoTracking()
            .Where(i => routedIds.Contains(i.Id) && i.Kind == ChannelVocabulary.KindRelease && i.Status == ChannelVocabulary.StatusDraft)
            .ToDictionaryAsync(i => i.Id, cancellationToken);
        var open = routed
            .Where(r => drafts.ContainsKey(r.Request.ContentItemId))
            .OrderBy(r => r.Request.RequestedScenarioTime ?? r.Request.ScenarioTime)
            .ThenBy(r => r.Request.WallClock)
            .ThenBy(r => r.Request.Id)
            .Take(PressApprovalVocabulary.MaxInboxItems)
            .ToList();

        // Notices: embargo cancels of orgs that require approval and route to this human (D4-007 #3, wire-internal).
        var cancels = await _db.PressReleaseEvents
            .AsNoTracking()
            .Where(e => e.Kind == PressApprovalVocabulary.KindEmbargoCancelled)
            .OrderByDescending(e => e.WallClock)
            .ThenByDescending(e => e.Id)
            .Take(NoticeCandidateCap)
            .ToListAsync(cancellationToken);
        var effective = await _settings.EffectiveManyAsync(cancels.Select(c => c.OrgPersonaId), cancellationToken);
        var noticeRows = cancels
            .Where(c => effective.GetValueOrDefault(c.OrgPersonaId) is { Required: true, Routing: { } route } && identity.Qualifies(route))
            .ToList();
        var noticeIds = noticeRows.Select(c => c.ContentItemId).Distinct().ToList();
        var noticeItems = await _db.ContentItems
            .AsNoTracking()
            .Where(i => noticeIds.Contains(i.Id) && i.Kind == ChannelVocabulary.KindRelease)
            .ToDictionaryAsync(i => i.Id, cancellationToken);
        noticeRows = noticeRows.Where(c => noticeItems.ContainsKey(c.ContentItemId)).Take(PressApprovalVocabulary.MaxInboxNotices).ToList();

        var names = await PressHumanNames.ResolveAsync(
            _db,
            open.Select(r => Requester(r.Request)).Concat(noticeRows.Select(c => c.ActingHumanId)),
            cancellationToken);
        var orgNames = await OrgNamesAsync(open.Select(r => drafts[r.Request.ContentItemId]).Concat(noticeItems.Values), cancellationToken);

        // Re-review S-5: the "own" rule's trails and revisions for every open item in two queries, not two per item.
        var openIds = open.Select(r => r.Request.ContentItemId).ToList();
        var trails = await _trail.TrailsAsync(openIds, cancellationToken);
        var revisions = await RevisionFactsAsync(openIds, cancellationToken);
        var pending = new List<PressApprovalSummaryDto>(open.Count);
        foreach (var (request, routing) in open)
        {
            var item = drafts[request.ContentItemId];
            var canApprove = await CanApproveAsync(
                identity, routing, request, PressApprovalVocabulary.StatusPending, item, trails[item.Id].ToList(), [.. revisions[item.Id]], cancellationToken);
            pending.Add(Summary(request, item, PressApprovalVocabulary.StatusPending, orgNames, names, canApprove));
        }

        var notices = noticeRows.Select(c => new PressApprovalNoticeDto
        {
            Id = c.Id.ToString(),
            Kind = c.Kind,
            ReleaseId = c.ContentItemId.ToString(),
            OrgPersonaId = c.OrgPersonaId.ToString(),
            OrgName = orgNames.GetValueOrDefault(c.ContentItemId) ?? string.Empty,
            Headline = noticeItems[c.ContentItemId].Headline,
            By = Person(names, c.ActingHumanId),
            ScenarioTime = PressApprovalJson.Iso(c.ScenarioTime),
        }).ToList();

        var isApprover = routed.Count > 0
            || (await _settings.RoutesInEffectAsync(cancellationToken)).Any(route => identity.Qualifies(route));
        return PressApprovalResult.Ok(new PressApprovalInboxDto { Pending = pending, Notices = notices, IsApprover = isApprover });
    }

    /// <summary><c>GET /api/press/approvals/{releaseId}</c>: the release under review, its draft diff and its audit trail.</summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="releaseId">The release.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The review, or the one 404.</returns>
    public async Task<PressApprovalResult<PressApprovalDetailDto>> DetailAsync(
        string humanId, Guid releaseId, CancellationToken cancellationToken = default)
    {
        if (Scope() is null || string.IsNullOrWhiteSpace(humanId))
        {
            return PressApprovalResult.Refused<PressApprovalDetailDto>(PressApprovalOutcome.Unauthorized);
        }

        if (await RoutedAsync(humanId, releaseId, cancellationToken) is not { } routed)
        {
            return PressApprovalResult.Refused<PressApprovalDetailDto>(PressApprovalOutcome.NotFound);
        }

        var (request, routing, identity, item, trail, _) = routed;
        var status = StatusOf(request, trail);
        var names = await PressHumanNames.ResolveAsync(
            _db, trail.Select(e => e.ActingHumanId).Append(Requester(request)), cancellationToken);
        var orgNames = await OrgNamesAsync([item], cancellationToken);
        var canApprove = await CanApproveAsync(
            identity, routing, request, status, item, trail, [.. (await RevisionFactsAsync([item.Id], cancellationToken))[item.Id]], cancellationToken);
        var payload = ReleasePayloadReader.TryParseObject(item.PayloadJson) is { } json
            ? ReleasePayloadReader.Read(json, fromStore: true, [])
            : null;
        if (payload is null)
        {
            // A payload that no longer reads is never shown (fail closed).
            return PressApprovalResult.Refused<PressApprovalDetailDto>(PressApprovalOutcome.NotFound);
        }

        var staff = await _projector.ToStaffAsync(item, cancellationToken);
        var approval = await _trail.ReadAsync([item.Id], cancellationToken);
        var current = await ReleaseContentSnapshot.BuildAsync(_db, item, cancellationToken);
        var contentChanged = request.SnapshotJson is null
            || !string.Equals(
                ReleaseContentSnapshot.Fingerprint(current), ReleaseContentSnapshot.Fingerprint(request.SnapshotJson), StringComparison.Ordinal);
        return PressApprovalResult.Ok(new PressApprovalDetailDto
        {
            Approval = Summary(request, item, status, orgNames, names, canApprove),
            Release = new PressApprovalReleaseDto
            {
                Id = item.Id.ToString(),
                State = ReleaseAuthorService.StateOf(item.Status, item.Version, approval.GetValueOrDefault(item.Id)),
                Headline = item.Headline,
                BodyHtml = item.BodyHtml,
                Payload = new ReleaseParticipantPayloadDto
                {
                    Org = new ReleaseOrgRefDto
                    {
                        Name = payload.OrgName ?? orgNames.GetValueOrDefault(item.Id) ?? string.Empty,
                        OutletId = payload.OrgOutletId?.ToString(),
                    },
                    Contact = payload.Contact,
                    Dateline = payload.Dateline,
                    Document = ReleasePayloadReader.Document(payload),
                },
                Media = staff.Media,
                Version = item.Version,
                Letterhead = await LetterheadAsync(payload.OrgOutletId, cancellationToken),
            },
            Diff = Diff(request, trail, current, contentChanged),
            ContentChanged = contentChanged,
            Audit = trail.Select(e => AuditEntry(e, names)).ToList(),
        });
    }

    /// <summary><c>POST /api/press/approvals/{releaseId}/approve</c>.</summary>
    /// <param name="humanId">The session's acting human (the approver).</param>
    /// <param name="releaseId">The release.</param>
    /// <param name="request">The untrusted request.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The decision and what the release became, or the refusal.</returns>
    public async Task<PressApprovalResult<PressApprovalDecisionDto>> ApproveAsync(
        string humanId, Guid releaseId, PressApproveRequest? request, CancellationToken cancellationToken = default)
    {
        if (Scope() is not { } exerciseId || string.IsNullOrWhiteSpace(humanId))
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Unauthorized);
        }

        if (await RoutedAsync(humanId, releaseId, cancellationToken) is not { } routed)
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.NotFound);
        }

        if (request is null)
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Invalid, BodyRequiredMessage);
        }

        if (request.Confirmed != true)
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Invalid, ConfirmRequiredMessage);
        }

        if (request.Version is null)
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Invalid, VersionRequiredMessage);
        }

        if (!Guid.TryParse(request.ApprovalId, out var reviewed) || reviewed == Guid.Empty)
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Invalid, ApprovalIdRequiredMessage);
        }

        if (!IsRequestOf(routed, reviewed))
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Invalid, UnknownApprovalMessage);
        }

        if (WhyNotActionable(routed, request.Version, reviewed) is { } refusal)
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Conflict, refusal);
        }

        var (pending, routing, identity, item, trail, _) = routed;
        var revisions = (await RevisionFactsAsync([item.Id], cancellationToken))[item.Id];
        if (IsOwn(identity, pending, item, trail, [.. revisions]) && !await SelfApprovalAllowedAsync(routing, humanId, cancellationToken))
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Forbidden, SelfApprovalMessage);
        }

        // Gate-1 W-1: the approval covers exactly what was submitted. A change the version did not record (a staff edit or a
        // restore while pending) is refused; nothing is written.
        var snapshot = await ReleaseContentSnapshot.BuildAsync(_db, item, cancellationToken);
        var fingerprint = ReleaseContentSnapshot.Fingerprint(snapshot);
        if (pending.SnapshotJson is null
            || !string.Equals(fingerprint, ReleaseContentSnapshot.Fingerprint(pending.SnapshotJson), StringComparison.Ordinal))
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Conflict, ContentChangedMessage);
        }

        // Gate-1 S-2: the author's confirmed intent is read BEFORE anything is recorded. An unreadable intent (or a schedule
        // whose time does not parse) is refused; it never falls back to publishing now.
        if (!TryReadIntent(pending, out var embargo, out var crossPost))
        {
            LogIntentUnreadable(item.Id, pending.Id);
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Conflict, IntentUnreadableMessage);
        }

        var time = await _clock.NowAsync(exerciseId, cancellationToken);
        var row = DecisionRow(pending, item, PressApprovalVocabulary.KindApproved, humanId, identity, time);
        row.Sequence = routed.NextSequence;
        row.SnapshotJson = snapshot;
        row.Fingerprint = fingerprint;

        // CR-2: the approval covers the author's intent too (timing, cross-post and its text); a publish that rides it must
        // match it exactly. Re-review W-1: it also records the revision high-water mark, the boundary of "own" next time.
        row.IntentJson = PressApprovalJson.Write(PressApprovalJson.Read<StoredIntent>(pending.IntentJson)! with
        {
            RevisionHighWater = revisions.Select(r => r.Number).DefaultIfEmpty(0).Max(),
        });
        var facts = new PressApprovalFacts(pending.Id, LatencySeconds(pending, time), ApproverHumanId: humanId);
        if (!await CommitDecisionAsync(row, ChannelTelemetryEventTypes.PressApprovalApproved, facts, humanId, time, cancellationToken))
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Conflict, NotPendingMessage);
        }

        // The decision has committed. Now the author's confirmed intent, as the author (participant origin).
        var (applied, lapsed) = await _publisher.ApplyApprovedAsync(
            Requester(pending), item.Id, item.Version, embargo, crossPost, cancellationToken);
        if (applied.Outcome != ReleasePublishOutcome.Ok || applied.Value is not { } done)
        {
            LogApplyRefused(item.Id, pending.Id, applied.Outcome);
            var outcome = applied.Outcome == ReleasePublishOutcome.Invalid ? PressApprovalOutcome.Invalid : PressApprovalOutcome.Conflict;
            var prefix = await ApprovalStillCoversAsync(row, cancellationToken) ? PublishRefusedMessage : PublishRefusedChangedMessage;
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(outcome, [prefix, .. applied.Errors]);
        }

        return PressApprovalResult.Ok(new PressApprovalDecisionDto
        {
            ApprovalId = pending.Id.ToString(),
            ReleaseId = item.Id.ToString(),
            Decision = PressApprovalVocabulary.KindApproved,
            ScenarioTime = PressApprovalJson.Iso(time.ScenarioTime),
            ReleaseState = done.Release.State,
            ScheduledScenarioTime = done.Release.ScheduledScenarioTime,
            EmbargoLapsed = lapsed,
            PairedPost = done.PairedPost,
        });
    }

    /// <summary><c>POST /api/press/approvals/{releaseId}/return</c>: back to the author with a required note.</summary>
    /// <param name="humanId">The session's acting human (any routed approver, the submitter included).</param>
    /// <param name="releaseId">The release.</param>
    /// <param name="request">The untrusted request.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The decision, or the refusal.</returns>
    public async Task<PressApprovalResult<PressApprovalDecisionDto>> ReturnAsync(
        string humanId, Guid releaseId, PressReturnRequest? request, CancellationToken cancellationToken = default)
    {
        if (Scope() is not { } exerciseId || string.IsNullOrWhiteSpace(humanId))
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Unauthorized);
        }

        if (await RoutedAsync(humanId, releaseId, cancellationToken) is not { } routed)
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.NotFound);
        }

        if (request is null)
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Invalid, BodyRequiredMessage);
        }

        var note = request.Note is null ? string.Empty : PressPlainText.Clean(request.Note, multiline: true);
        if (note.Length == 0)
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Invalid, NoteRequiredMessage);
        }

        var noteLength = PressPlainText.CodePointLength(note);
        if (noteLength > PressApprovalVocabulary.MaxNoteLength || note.Length > PressReleaseEvent.MaxNoteLength)
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Invalid, NoteTooLongMessage);
        }

        if (!Guid.TryParse(request.ApprovalId, out var reviewed) || reviewed == Guid.Empty)
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Invalid, ApprovalIdRequiredMessage);
        }

        if (!IsRequestOf(routed, reviewed))
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Invalid, UnknownApprovalMessage);
        }

        if (WhyNotActionable(routed, request.Version, reviewed) is { } refusal)
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Conflict, refusal);
        }

        var (pending, _, identity, item, _, _) = routed;
        var time = await _clock.NowAsync(exerciseId, cancellationToken);
        var row = DecisionRow(pending, item, PressApprovalVocabulary.KindReturned, humanId, identity, time);
        row.Sequence = routed.NextSequence;
        row.Note = note;
        var facts = new PressApprovalFacts(pending.Id, LatencySeconds(pending, time), ApproverHumanId: humanId, NoteLength: noteLength);
        if (!await CommitDecisionAsync(row, ChannelTelemetryEventTypes.PressApprovalReturned, facts, humanId, time, cancellationToken))
        {
            return PressApprovalResult.Refused<PressApprovalDecisionDto>(PressApprovalOutcome.Conflict, NotPendingMessage);
        }

        return PressApprovalResult.Ok(new PressApprovalDecisionDto
        {
            ApprovalId = pending.Id.ToString(),
            ReleaseId = item.Id.ToString(),
            Decision = PressApprovalVocabulary.KindReturned,
            ScenarioTime = PressApprovalJson.Iso(time.ScenarioTime),
            ReleaseState = PressVocabulary.StateReturned,
        });
    }

    /// <summary>
    /// <c>GET /api/press/releases/{id}/audit</c>: the release's approval trail for its own org's authors (story 04's
    /// visibility rule), oldest first.
    /// </summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="releaseId">The release.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The trail, or the one 404.</returns>
    public async Task<PressApprovalResult<IReadOnlyList<PressReleaseAuditEntryDto>>> AuthorAuditAsync(
        string humanId, Guid releaseId, CancellationToken cancellationToken = default)
    {
        if (Scope() is null || string.IsNullOrWhiteSpace(humanId))
        {
            return PressApprovalResult.Refused<IReadOnlyList<PressReleaseAuditEntryDto>>(PressApprovalOutcome.Unauthorized);
        }

        if (await _authors.ResolveReleaseAsync(humanId, releaseId, cancellationToken) is null)
        {
            return PressApprovalResult.Refused<IReadOnlyList<PressReleaseAuditEntryDto>>(PressApprovalOutcome.NotFound);
        }

        var trail = await _trail.TrailAsync(releaseId, cancellationToken);
        var names = await PressHumanNames.ResolveAsync(_db, trail.Select(e => e.ActingHumanId), cancellationToken);
        return PressApprovalResult.Ok<IReadOnlyList<PressReleaseAuditEntryDto>>(trail.Select(e => AuditEntry(e, names)).ToList());
    }

    /// <summary>
    /// <c>GET /api/press/staff/releases/{id}/audit</c>: the full trail for staff (Q-E5-6): wall clock, human ids, the actor
    /// kind, the routing snapshot and the intent. Any release of the resolved exercise, whoever wrote it.
    /// </summary>
    /// <param name="releaseId">The release.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The trail, or the one 404.</returns>
    public async Task<PressApprovalResult<IReadOnlyList<PressStaffAuditEntryDto>>> StaffAuditAsync(
        Guid releaseId, CancellationToken cancellationToken = default)
    {
        if (Scope() is not { } exerciseId)
        {
            return PressApprovalResult.Refused<IReadOnlyList<PressStaffAuditEntryDto>>(PressApprovalOutcome.Unauthorized);
        }

        var exists = await _db.ContentItems
            .AsNoTracking()
            .AnyAsync(i => i.Id == releaseId && i.Kind == ChannelVocabulary.KindRelease, cancellationToken);
        if (!exists)
        {
            return PressApprovalResult.Refused<IReadOnlyList<PressStaffAuditEntryDto>>(PressApprovalOutcome.NotFound);
        }

        var trail = await _trail.TrailAsync(releaseId, cancellationToken);
        var names = new Dictionary<string, string>(
            await PressHumanNames.ResolveAsync(_db, trail.Select(e => e.ActingHumanId), cancellationToken), StringComparer.Ordinal);
        var staffIds = trail
            .Where(e => e.ActorKind == PressApprovalVocabulary.ActorStaff && Guid.TryParse(e.ActingHumanId, out _))
            .Select(e => Guid.Parse(e.ActingHumanId))
            .Distinct()
            .ToList();
        if (staffIds.Count > 0)
        {
            // StaffUser carries no global filter (a staff human spans exercises): the name read is bounded to the resolved
            // exercise's own organization, so a staff user of another customer with a matching id is never named (fails
            // closed to no names when the organization does not resolve).
            var organizationId = (await _exerciseFacts.GetAsync(exerciseId, cancellationToken))?.OrganizationId;
            var staff = await _db.StaffUsers
                .AsNoTracking()
                .InOrganization(organizationId)
                .Where(u => staffIds.Contains(u.Id))
                .Select(u => new { u.Id, u.DisplayName })
                .ToListAsync(cancellationToken);
            foreach (var user in staff)
            {
                names.TryAdd(user.Id.ToString(), user.DisplayName);
            }
        }

        return PressApprovalResult.Ok<IReadOnlyList<PressStaffAuditEntryDto>>(trail.Select(e =>
        {
            var intent = PressApprovalJson.Read<StoredIntent>(e.IntentJson);
            return new PressStaffAuditEntryDto
            {
                Id = e.Id.ToString(),
                ApprovalId = e.ApprovalId?.ToString(),
                Kind = e.Kind,
                OrgPersonaId = e.OrgPersonaId.ToString(),
                ActingHumanId = e.ActingHumanId,
                // SG-A: a system row names no one, even if some account's acting id is literally "system".
                ActorDisplayName = e.ActorKind == PressApprovalVocabulary.ActorSystem ? null : names.GetValueOrDefault(e.ActingHumanId),
                ActorKind = e.ActorKind,
                ScenarioTime = PressApprovalJson.Iso(e.ScenarioTime),
                WallClock = PressApprovalJson.Iso(e.WallClock),
                RequestedScenarioTime = e.RequestedScenarioTime is { } rs ? PressApprovalJson.Iso(rs) : null,
                RequestedWallClock = e.RequestedWallClock is { } rw ? PressApprovalJson.Iso(rw) : null,
                RequestedByHumanId = e.RequestedByHumanId,
                ReleaseVersion = e.ReleaseVersion,
                Note = e.Note,
                Timing = intent is null ? null : Timing(intent, SnapshotHeadline(e.SnapshotJson)),
                CrossPost = intent?.CrossPost,
                Routing = PressApprovalJson.Read<PressApprovalRouting>(e.RoutingJson)?.ToDto(),
            };
        }).ToList());
    }

    /// <summary>The status of <paramref name="request"/>: the first row after it decides (none = still pending).</summary>
    internal static string StatusOf(PressReleaseEvent request, IReadOnlyList<PressReleaseEvent> trail) =>
        trail.FirstOrDefault(e => e.Sequence > request.Sequence)?.Kind switch
        {
            null => PressApprovalVocabulary.StatusPending,
            PressApprovalVocabulary.KindApproved => PressApprovalVocabulary.StatusApproved,
            PressApprovalVocabulary.KindReturned => PressApprovalVocabulary.StatusReturned,
            PressApprovalVocabulary.KindBypassed => PressApprovalVocabulary.StatusBypassed,
            _ => PressApprovalVocabulary.StatusClosed,
        };

    private static string Requester(PressReleaseEvent request) =>
        string.IsNullOrEmpty(request.RequestedByHumanId) ? request.ActingHumanId : request.RequestedByHumanId;

    private static PressPersonRefDto? Person(IReadOnlyDictionary<string, string> names, string? humanId) =>
        humanId is not null && names.TryGetValue(humanId, out var name) ? new PressPersonRefDto { DisplayName = name } : null;

    /// <summary>
    /// The requested timing and cross-post. <paramref name="headline"/> is the headline the cross-post falls back to (the
    /// release's at the request), so <c>crossPostText</c> is exactly what would be posted.
    /// </summary>
    private static PressApprovalTimingDto Timing(StoredIntent? intent, string? headline) => new()
    {
        Action = intent?.Action == ReleaseApprovalIntent.ActionSchedule ? ReleaseApprovalIntent.ActionSchedule : ReleaseApprovalIntent.ActionPublish,
        ScheduledScenarioTime = intent?.Action == ReleaseApprovalIntent.ActionSchedule
            ? TryParseInstant(intent.ScenarioTime, out var at) ? PressApprovalJson.Iso(at) : intent.ScenarioTime
            : null,
        CrossPost = intent?.CrossPost ?? false,
        CrossPostText = CrossPostTextOf(intent, headline),
    };

    /// <summary>The exact cross-post text of <paramref name="intent"/> (its text, or the headline fallback), or null when none.</summary>
    private static string? CrossPostTextOf(StoredIntent? intent, string? headline) =>
        intent is { CrossPost: true }
            ? headline is null
                ? (string.IsNullOrWhiteSpace(intent.CrossPostText) ? null : intent.CrossPostText.Trim())
                : ReleaseIntentTerms.EffectiveText(intent.CrossPostText, headline)
            : null;

    /// <summary>The headline of a stored content snapshot, or null when there is none.</summary>
    private static string? SnapshotHeadline(string? snapshotJson)
    {
        if (string.IsNullOrWhiteSpace(snapshotJson))
        {
            return null;
        }

        try
        {
            return JsonNode.Parse(snapshotJson)?["headline"]?.GetValue<string>();
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or FormatException)
        {
            return null;
        }
    }

    /// <summary>
    /// Reads a request's stored intent into what approve applies: the embargo (a schedule's time) and the cross-post. False
    /// when the intent is missing, names an unknown action, or is a schedule whose time does not parse (fail closed).
    /// </summary>
    private static bool TryReadIntent(PressReleaseEvent pending, out DateTimeOffset? embargo, out ReleaseCrossPostRequest? crossPost)
    {
        embargo = null;
        crossPost = null;
        var intent = PressApprovalJson.Read<StoredIntent>(pending.IntentJson);
        switch (intent?.Action)
        {
            case ReleaseApprovalIntent.ActionPublish:
                break;
            case ReleaseApprovalIntent.ActionSchedule when TryParseInstant(intent.ScenarioTime, out var at):
                embargo = at;
                break;
            default:
                return false;
        }

        crossPost = intent.CrossPost ? new ReleaseCrossPostRequest { Text = intent.CrossPostText } : null;
        return true;
    }

    /// <summary>A row the participant world shows as an actor-less <c>closed</c>: a staff bypass or a lapse.</summary>
    private static bool IsStaffClosure(PressReleaseEvent e) =>
        e.Kind is PressApprovalVocabulary.KindBypassed or PressApprovalVocabulary.KindClosed;

    /// <summary>The participant-facing approval status: a staff bypass reads <c>closed</c> (Gate-1 S-3).</summary>
    private static string ParticipantStatus(string status) =>
        status == PressApprovalVocabulary.StatusBypassed ? PressApprovalVocabulary.StatusClosed : status;

    private static bool TryParseInstant(string? value, out DateTimeOffset instant)
    {
        instant = default;
        return !string.IsNullOrWhiteSpace(value)
            && DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out instant);
    }

    /// <summary>Scenario seconds from the request to the decision, never negative (a rewound clock reads 0).</summary>
    private static double LatencySeconds(PressReleaseEvent request, ContentEventTime time) =>
        Math.Max(0, Math.Floor((time.ScenarioTime - (request.RequestedScenarioTime ?? request.ScenarioTime)).TotalSeconds));

    private static PressApprovalSummaryDto Summary(
        PressReleaseEvent request,
        ContentItem item,
        string status,
        IReadOnlyDictionary<Guid, string> orgNames,
        IReadOnlyDictionary<string, string> names,
        bool canApprove)
    {
        var intent = PressApprovalJson.Read<StoredIntent>(request.IntentJson);
        return new PressApprovalSummaryDto
        {
            ApprovalId = request.Id.ToString(),
            ReleaseId = item.Id.ToString(),
            OrgPersonaId = request.OrgPersonaId.ToString(),
            OrgName = orgNames.GetValueOrDefault(item.Id) ?? string.Empty,
            Headline = item.Headline,
            Status = ParticipantStatus(status),
            RequestedBy = Person(names, Requester(request)),
            RequestedScenarioTime = PressApprovalJson.Iso(request.RequestedScenarioTime ?? request.ScenarioTime),
            Timing = Timing(intent, item.Headline),
            CrossPost = intent?.CrossPost ?? false,
            CrossPostText = CrossPostTextOf(intent, item.Headline),
            Version = item.Version,
            CanApprove = canApprove,
        };
    }

    /// <summary>
    /// One participant audit row. A staff bypass is shown as an in-fiction <c>closed</c> with no actor (Gate-1 S-3): the
    /// participant world never reads the staff machinery; the staff audit keeps <c>bypassed</c> and who did it.
    /// </summary>
    private static PressReleaseAuditEntryDto AuditEntry(PressReleaseEvent e, IReadOnlyDictionary<string, string> names) => new()
    {
        Id = e.Id.ToString(),
        Kind = IsStaffClosure(e) ? PressApprovalVocabulary.AuditKindClosed : e.Kind,
        By = IsStaffClosure(e) ? null : Person(names, e.ActingHumanId),
        ScenarioTime = PressApprovalJson.Iso(e.ScenarioTime),
        Note = e.Kind == PressApprovalVocabulary.KindReturned ? e.Note : null,
        Timing = e.Kind == PressApprovalVocabulary.KindApprovalRequested
            ? Timing(PressApprovalJson.Read<StoredIntent>(e.IntentJson), SnapshotHeadline(e.SnapshotJson))
            : null,
    };

    private static PressReleaseEvent DecisionRow(
        PressReleaseEvent pending, ContentItem item, string kind, string humanId, PressApproverIdentity identity, ContentEventTime time) => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = item.ExerciseId,
        ContentItemId = item.Id,
        ApprovalId = pending.Id,
        Kind = kind,
        OrgPersonaId = pending.OrgPersonaId,
        ActingHumanId = humanId,
        ActorKind = identity.ActorKind,
        ScenarioTime = time.ScenarioTime,
        WallClock = time.WallClock,
        RequestedScenarioTime = pending.RequestedScenarioTime ?? pending.ScenarioTime,
        RequestedWallClock = pending.RequestedWallClock ?? pending.WallClock,
        RequestedByHumanId = Requester(pending),
        ReleaseVersion = item.Version,
    };

    /// <summary>Whether <paramref name="approvalId"/> is a request on this release's trail (any, open or earlier; SG-D).</summary>
    private static bool IsRequestOf(RoutedRequest routed, Guid approvalId) =>
        routed.Trail.Any(e => e.Kind == PressApprovalVocabulary.KindApprovalRequested && e.Id == approvalId);

    /// <summary>
    /// 409 reasons: nothing is waiting (the latest request is decided or closed, or the release left draft); the request the
    /// approver reviewed is not the open one (resubmitted since; story 10 cold review); or the version sent is stale.
    /// </summary>
    private static string? WhyNotActionable(RoutedRequest routed, int? version, Guid reviewedApprovalId)
    {
        if (StatusOf(routed.Request, routed.Trail) != PressApprovalVocabulary.StatusPending
            || !string.Equals(routed.Item.Status, ChannelVocabulary.StatusDraft, StringComparison.Ordinal))
        {
            return NotPendingMessage;
        }

        if (routed.Request.Id != reviewedApprovalId)
        {
            return ResubmittedMessage;
        }

        return version is { } sent && sent != routed.Item.Version ? StaleVersionMessage : null;
    }

    private Guid? Scope() => _exerciseContext.CurrentExerciseId is { } scope && scope != Guid.Empty ? scope : null;

    /// <summary>The release's latest request, if <paramref name="humanId"/> is routed for it; else null (the one 404).</summary>
    private async Task<RoutedRequest?> RoutedAsync(string humanId, Guid releaseId, CancellationToken cancellationToken)
    {
        if (releaseId == Guid.Empty)
        {
            return null;
        }

        var read = await _trail.ReadTrailAsync(releaseId, cancellationToken);
        var trail = read.Live;
        var request = trail.LastOrDefault(e => e.Kind == PressApprovalVocabulary.KindApprovalRequested);
        var routing = PressApprovalJson.Read<PressApprovalRouting>(request?.RoutingJson);
        if (request is null || routing is null)
        {
            return null;
        }

        var identity = await _directory.DescribeAsync(humanId, cancellationToken);
        if (!identity.Qualifies(routing))
        {
            return null;
        }

        var item = await _db.ContentItems
            .AsNoTracking()
            .FirstOrDefaultAsync(i => i.Id == releaseId && i.Kind == ChannelVocabulary.KindRelease, cancellationToken);
        return item is null ? null : new RoutedRequest(request, routing, identity, item, trail, read.NextSequence);
    }

    private async Task<bool> CanApproveAsync(
        PressApproverIdentity identity,
        PressApprovalRouting? routing,
        PressReleaseEvent request,
        string status,
        ContentItem item,
        IReadOnlyList<PressReleaseEvent> trail,
        IReadOnlyList<RevisionFact> revisions,
        CancellationToken cancellationToken) =>
        status == PressApprovalVocabulary.StatusPending
        && string.Equals(item.Status, ChannelVocabulary.StatusDraft, StringComparison.Ordinal)
        && identity.Qualifies(routing)
        && (!IsOwn(identity, request, item, trail, revisions)
            || await SelfApprovalAllowedAsync(routing, identity.HumanId, cancellationToken));

    /// <summary>The authorship facts of every revision of <paramref name="itemIds"/>, in one query (re-review S-5).</summary>
    private async Task<ILookup<Guid, RevisionFact>> RevisionFactsAsync(List<Guid> itemIds, CancellationToken cancellationToken)
    {
        if (itemIds.Count == 0)
        {
            return Array.Empty<RevisionFact>().ToLookup(r => r.ContentItemId);
        }

        var ids = itemIds.Distinct().ToList();
        var rows = await _db.ContentItemRevisions
            .AsNoTracking()
            .Where(r => ids.Contains(r.ContentItemId))
            .Select(r => new RevisionFact(r.ContentItemId, r.Number, r.Kind, r.ActingHumanId, r.WallClock))
            .ToListAsync(cancellationToken);
        return rows.ToLookup(r => r.ContentItemId);
    }

    /// <summary>
    /// Whether the release is <paramref name="approver"/>'s own for the self-approval rule (cold review W-2, re-review W-1):
    /// they submitted this request, OR they wrote any of the content since the release was last APPROVED, through the
    /// participant routes or (re-review SG-5) in the staff console as the staff user their person is. A return and a
    /// resubmit never reset it (only an approval does). With no approval before this request, the release's creation and
    /// every revision count. After one, a revision numbered past the approval's stored high-water mark counts (numbers, not
    /// wall clocks: story 04's edit coalescing folds an edit into an earlier revision without a new timestamp).
    /// </summary>
    /// <remarks>
    /// <b>Coalescing.</b> Story 04 folds a same-human edit made within <see cref="ReleaseAuthorService.EditCoalescingWindow"/>
    /// of the latest <c>edit</c> revision into that revision, writing no new one. So an edit made just AFTER an approval can
    /// hide inside the revision AT the mark. That is the only place it can hide (a fold goes into the latest revision only),
    /// so the mark revision also counts when it is this human's <c>edit</c>, the approval landed inside the window after it,
    /// and the release has changed since the approval (this request's version is not the approved one). Fail-safe: at worst
    /// another approver is needed.
    /// </remarks>
    private static bool IsOwn(
        PressApproverIdentity approver,
        PressReleaseEvent request,
        ContentItem item,
        IReadOnlyList<PressReleaseEvent> trail,
        IReadOnlyList<RevisionFact> revisions)
    {
        if (string.Equals(Requester(request), approver.HumanId, StringComparison.Ordinal))
        {
            return true;
        }

        // The approver's participant id, and their person id as a staff user (an edit in the staff console; SG-5).
        var me = approver.AuthorIds;
        var boundary = trail.LastOrDefault(e => e.Sequence < request.Sequence && e.Kind == PressApprovalVocabulary.KindApproved);
        if (boundary is null || PressApprovalJson.Read<StoredIntent>(boundary.IntentJson)?.RevisionHighWater is not { } mark)
        {
            // Never approved (or an approval without a mark, read fail-safe): the creation and every revision count.
            return me.Contains(item.ActingHumanId) || revisions.Any(r => me.Contains(r.ActingHumanId));
        }

        if (revisions.Any(r => r.Number > mark && me.Contains(r.ActingHumanId)))
        {
            return true;
        }

        var atMark = revisions.FirstOrDefault(r => r.Number == mark);
        return atMark is not null
            && string.Equals(atMark.Kind, ChannelVocabulary.RevisionEdit, StringComparison.Ordinal)
            && me.Contains(atMark.ActingHumanId)
            && boundary.WallClock - atMark.WallClock < ReleaseAuthorService.EditCoalescingWindow
            && request.ReleaseVersion != boundary.ReleaseVersion;
    }

    /// <summary>Self-approval: only with the routing's flag on AND when the submitter is the ONLY routed approver.</summary>
    private async Task<bool> SelfApprovalAllowedAsync(PressApprovalRouting? routing, string humanId, CancellationToken cancellationToken)
    {
        if (routing is not { AllowSelfApproval: true })
        {
            return false;
        }

        var approvers = await _directory.ApproversAsync(routing, cancellationToken);
        return approvers.Count == 1 && string.Equals(approvers[0], humanId, StringComparison.Ordinal);
    }

    /// <summary>The org display name of each release (the payload's stamped name, else the org persona's).</summary>
    private async Task<IReadOnlyDictionary<Guid, string>> OrgNamesAsync(IEnumerable<ContentItem> items, CancellationToken cancellationToken)
    {
        var names = new Dictionary<Guid, string>();
        var missing = new Dictionary<Guid, Guid>();
        foreach (var item in items.DistinctBy(i => i.Id))
        {
            var payload = ReleasePayloadReader.TryParseObject(item.PayloadJson) is { } json
                ? ReleasePayloadReader.Read(json, fromStore: true, [])
                : null;
            if (payload?.OrgName is { Length: > 0 } name)
            {
                names[item.Id] = name;
            }
            else if (payload is not null)
            {
                missing[item.Id] = payload.OrgPersonaId;
            }
        }

        if (missing.Count > 0)
        {
            var personaIds = missing.Values.Distinct().ToList();
            var personas = await _db.Personas
                .AsNoTracking()
                .Where(p => personaIds.Contains(p.Id))
                .ToDictionaryAsync(p => p.Id, p => p.DisplayName, cancellationToken);
            foreach (var (itemId, personaId) in missing)
            {
                if (personas.TryGetValue(personaId, out var name))
                {
                    names[itemId] = name;
                }
            }
        }

        return names;
    }

    /// <summary>
    /// The draft diff of <paramref name="current"/>. When the content changed since THIS request was submitted, against this
    /// request's own snapshot (what the approver is being asked about; story 10 gap 3). Otherwise against the content of the most
    /// recent EARLIER request (what an approver last saw); null on a first request.
    /// </summary>
    private static PressReleaseDiffDto? Diff(
        PressReleaseEvent request, IReadOnlyList<PressReleaseEvent> trail, string current, bool contentChanged)
    {
        var baseline = contentChanged && request.SnapshotJson is not null
            ? request
            : trail.LastOrDefault(e => e.Kind == PressApprovalVocabulary.KindApprovalRequested
                && e.Sequence < request.Sequence
                && e.SnapshotJson is not null);
        if (baseline is null)
        {
            return null;
        }

        var outcome = StatusOf(baseline, trail);
        return ReleaseDiff.Compute(baseline.SnapshotJson!, current, new PressDiffBaselineDto
        {
            ApprovalId = baseline.Id.ToString(),
            Outcome = ReferenceEquals(baseline, request) || outcome != PressApprovalVocabulary.StatusPending
                ? ParticipantStatus(outcome)
                : PressApprovalVocabulary.StatusClosed,
            ScenarioTime = PressApprovalJson.Iso(baseline.RequestedScenarioTime ?? baseline.ScenarioTime),
        });
    }

    /// <summary>The org letterhead (story 04's shape: logo, address, contact) of the release's newsroom, or null.</summary>
    private async Task<ReleaseLetterheadDto?> LetterheadAsync(Guid? newsroomId, CancellationToken cancellationToken)
    {
        if (newsroomId is not { } id)
        {
            return null;
        }

        var newsroom = await _db.Outlets
            .AsNoTracking()
            .FirstOrDefaultAsync(o => o.Id == id && o.ChannelId == ChannelVocabulary.Press, cancellationToken);
        if (newsroom is null)
        {
            return null;
        }

        var logos = await _authors.SignLogosAsync([newsroom], cancellationToken);
        return PressLetterhead.Read(newsroom.SkinOverridesJson, logos.GetValueOrDefault(newsroom.Id));
    }

    /// <summary>
    /// Saves a decision row and its one telemetry event together (in a transaction when relational). False when another
    /// decision took the position first (the trail's unique sequence): nothing of this one is kept.
    /// </summary>
    private async Task<bool> CommitDecisionAsync(
        PressReleaseEvent row, string eventType, PressApprovalFacts facts, string humanId, ContentEventTime time, CancellationToken cancellationToken)
    {
        var caller = new ContentCaller { Origin = ChannelVocabulary.OriginParticipant, ActingHumanId = humanId };
        var telemetry = PressTelemetry.ForApproval(
            eventType, new PressEventTarget(row.ExerciseId, row.ContentItemId, row.OrgPersonaId), facts, caller, time);

        // CR-1: the slot came from the read that found the request pending. If anything took it since, another decision won:
        // nothing of this one is written. The unique (ExerciseId, ContentItemId, Sequence) index decides a true race below.
        if (await _trail.SlotTakenAsync(row.ContentItemId, row.Sequence, cancellationToken))
        {
            LogDecisionRace(row.ContentItemId, row.Kind);
            return false;
        }

        await using var transaction = _db.Database.IsRelational()
            ? await _db.Database.BeginTransactionAsync(cancellationToken)
            : null;
        _db.PressReleaseEvents.Add(row);
        _db.TelemetryEvents.Add(telemetry);
        try
        {
            await _db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException ex) when (PressApprovalJson.IsUniqueViolation(ex))
        {
            _db.Entry(row).State = EntityState.Detached;
            _db.Entry(telemetry).State = EntityState.Detached;
            LogDecisionRace(row.ContentItemId, row.Kind);
            return false;
        }

        if (transaction is not null)
        {
            await transaction.CommitAsync(cancellationToken);
        }

        return true;
    }

    /// <summary>
    /// Whether the just-committed approval still covers the release as it is in the store now (Gate-1 W-3): it is still the
    /// release's latest trail row, the release is still a draft, and its content fingerprint is the approved one. Only then can
    /// the author publish without a new approval.
    /// </summary>
    private async Task<bool> ApprovalStillCoversAsync(PressReleaseEvent approved, CancellationToken cancellationToken)
    {
        var latest = await _trail.LatestAsync(approved.ContentItemId, cancellationToken);
        if (latest?.Id != approved.Id)
        {
            return false;
        }

        var current = await _db.ContentItems
            .AsNoTracking()
            .FirstOrDefaultAsync(i => i.Id == approved.ContentItemId && i.Kind == ChannelVocabulary.KindRelease, cancellationToken);
        return current is not null
            && string.Equals(current.Status, ChannelVocabulary.StatusDraft, StringComparison.Ordinal)
            && string.Equals(
                approved.Fingerprint, await ReleaseContentSnapshot.FingerprintAsync(_db, current, cancellationToken), StringComparison.Ordinal);
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Release {ReleaseId} was approved ({ApprovalId}) but applying the author's intent was refused ({Outcome}); the approval stands.")]
    private partial void LogApplyRefused(Guid releaseId, Guid approvalId, ReleasePublishOutcome outcome);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Information,
        Message = "A {Kind} decision on release {ReleaseId} lost a race to another decision; it was not recorded.")]
    private partial void LogDecisionRace(Guid releaseId, string kind);

    [LoggerMessage(
        EventId = 3,
        Level = LogLevel.Warning,
        Message = "Approval request {ApprovalId} of release {ReleaseId} carries an intent that cannot be read; the approve was refused.")]
    private partial void LogIntentUnreadable(Guid releaseId, Guid approvalId);

    /// <summary>One revision's authorship facts (the "own" rule; never the snapshot).</summary>
    private sealed record RevisionFact(Guid ContentItemId, int Number, string Kind, string ActingHumanId, DateTimeOffset WallClock);

    /// <summary>A release's latest request the caller is routed for, with what the routes need.</summary>
    /// <param name="NextSequence">The slot a decision takes, from the SAME read that found the request pending (CR-1).</param>
    private sealed record RoutedRequest(
        PressReleaseEvent Request,
        PressApprovalRouting Routing,
        PressApproverIdentity Identity,
        ContentItem Item,
        IReadOnlyList<PressReleaseEvent> Trail,
        int NextSequence);
}

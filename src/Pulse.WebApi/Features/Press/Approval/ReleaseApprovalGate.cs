namespace Pulse.WebApi.Features.Press.Approval;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Kind;

/// <summary>
/// The release approval gate (PC-4 <see cref="IReleaseApprovalGate"/>; press-room story 06, #742; PRS-021). Story 05's publish
/// and schedule verbs consult it before the funnel. Off by default (PRS-016): with no settings the answer is always
/// <see cref="ReleaseApprovalDecision.Pass"/> and nothing is written. Scoped.
/// </summary>
/// <remarks>
/// <para>
/// <b>Decision.</b> An org that does not require approval passes; an open request of such an org has lapsed and does not hold
/// (Gate-1 W-1), and the gate records the lapse as a <c>closed</c> row so it cannot revive (re-review S-3). A release already pending is held again on the SAME approval (nothing written; the first confirm's timing and
/// cross-post stand). A release whose approval still covers this publish passes: latest row <c>approved</c>, content unchanged,
/// AND the same intent (action, embargo instant, cross-post decision and its exact text; cold review CR-2). Otherwise the release
/// is held: ONE <c>approval_requested</c> row (the routing snapshot, the author's intent, the content snapshot for the next diff)
/// and ONE <c>press_approval_requested</c> event, in one save.
/// </para>
/// <para>
/// <b>A hold never changes the release</b>: no funnel call, no <c>Version</c> bump (story 08 reads <c>pending_approval</c> at
/// the version it sent as its own submission). The approvers' notice is the inbox itself (D4-007 #3, wire-internal).
/// </para>
/// <para>
/// <b>Concurrency (cold review CR-1).</b> The request's slot comes from the same trail read the decision was made on, so two
/// confirms racing to hold the same release compute the same slot and collide on the unique
/// <c>(ExerciseId, ContentItemId, Sequence)</c> index (a pre-save check catches a slot already taken). The loser re-evaluates
/// once, so it is held on the winner's approval.
/// </para>
/// </remarks>
public sealed partial class ReleaseApprovalGate : IReleaseApprovalGate
{
    private readonly PulseDbContext _db;
    private readonly IExerciseContext _exerciseContext;
    private readonly PressReleaseTrail _trail;
    private readonly PressApprovalSettingsService _settings;
    private readonly PressApproverDirectory _directory;
    private readonly PressApprovalClock _clock;
    private readonly ILogger<ReleaseApprovalGate> _logger;

    /// <summary>Creates the gate.</summary>
    /// <param name="db">The exercise-scoped unit of work (shared with the publish verbs and the funnel).</param>
    /// <param name="exerciseContext">The server-resolved exercise scope.</param>
    /// <param name="trail">The release audit trail.</param>
    /// <param name="settings">The approval routing.</param>
    /// <param name="directory">Who the author is (participant or controller, C-1).</param>
    /// <param name="clock">The one clock read.</param>
    /// <param name="logger">Diagnostics.</param>
    public ReleaseApprovalGate(
        PulseDbContext db,
        IExerciseContext exerciseContext,
        PressReleaseTrail trail,
        PressApprovalSettingsService settings,
        PressApproverDirectory directory,
        PressApprovalClock clock,
        ILogger<ReleaseApprovalGate> logger)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(trail);
        ArgumentNullException.ThrowIfNull(settings);
        ArgumentNullException.ThrowIfNull(directory);
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(logger);
        _db = db;
        _exerciseContext = exerciseContext;
        _trail = trail;
        _settings = settings;
        _directory = directory;
        _clock = clock;
        _logger = logger;
    }

    /// <inheritdoc />
    public Task<ReleaseApprovalDecision> EvaluateAsync(
        ContentItem release, string humanId, CancellationToken cancellationToken = default) =>
        EvaluateAsync(release, humanId, ReleaseApprovalIntent.PublishNow, cancellationToken);

    /// <inheritdoc />
    public async Task<ReleaseApprovalDecision> EvaluateAsync(
        ContentItem release, string humanId, ReleaseApprovalIntent intent, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(release);
        ArgumentNullException.ThrowIfNull(intent);

        // Fail closed (COR-001): a release outside the resolved exercise is a caller fault, never a pass.
        if (_exerciseContext.CurrentExerciseId is not { } scope || scope == Guid.Empty || release.ExerciseId != scope
            || string.IsNullOrWhiteSpace(humanId))
        {
            throw new InvalidOperationException("The release approval gate was asked about a release outside the resolved scope.");
        }

        return await DecideAsync(release, humanId, intent, retryOnLostRace: true, cancellationToken);
    }

    private async Task<ReleaseApprovalDecision> DecideAsync(
        ContentItem release, string humanId, ReleaseApprovalIntent intent, bool retryOnLostRace, CancellationToken cancellationToken)
    {
        var org = ReleasePayloadReader.TryParseObject(release.PayloadJson) is { } payload
            && ReleasePayloadReader.Read(payload, fromStore: true, []) is { } readPayload
                ? readPayload.OrgPersonaId
                : (Guid?)null;
        if (org is null)
        {
            // Unreadable payload: the funnel refuses it; nothing to hold.
            return ReleaseApprovalDecision.Pass;
        }

        var (required, routing) = await _settings.EffectiveAsync(org.Value, cancellationToken);
        if (!required)
        {
            // Not required: any open request of this org has lapsed (Gate-1 W-1). Re-review S-3: record the lapse, so the
            // request cannot revive if approval is switched back on.
            await CloseLapsedAsync(release, cancellationToken);
            return ReleaseApprovalDecision.Pass;
        }

        // ONE read decides, and the slot a new request takes comes from it (CR-1).
        var trail = await _trail.ReadTrailAsync(release.Id, cancellationToken);
        var latest = trail.Latest;
        if (latest is { Kind: PressApprovalVocabulary.KindApprovalRequested, ApprovalId: { } pending })
        {
            return ReleaseApprovalDecision.Hold(pending);
        }

        if (latest is { Kind: PressApprovalVocabulary.KindApproved, Fingerprint: { } approved }
            && string.Equals(approved, await ReleaseContentSnapshot.FingerprintAsync(_db, release, cancellationToken), StringComparison.Ordinal)
            && await CoversAsync(latest, release, intent, cancellationToken))
        {
            return ReleaseApprovalDecision.Pass;
        }

        if (routing is null)
        {
            // Settings validation forbids it; if it happens anyway the release is still held (fail closed), and staff can
            // publish it (the audited bypass).
            LogHeldWithoutRoute(release.Id, org.Value);
        }

        var held = await RequestAsync(release, org.Value, humanId, intent, routing, trail.NextSequence, cancellationToken);
        if (held is not null)
        {
            return held;
        }

        // Lost the slot to a concurrent write: decide once more on the trail as it is now (normally: held on the winner's).
        return retryOnLostRace
            ? await DecideAsync(release, humanId, intent, retryOnLostRace: false, cancellationToken)
            : throw new InvalidOperationException($"The approval request for release {release.Id} lost two races in a row.");
    }

    /// <summary>
    /// Re-review S-3: when the release's latest row is an open request of an org that no longer requires approval (a lapse the
    /// settings save's closing pass missed), writes a <c>closed</c> row so the request cannot revive. The SYSTEM is its actor
    /// (re-review WR-1: <see cref="PressApprovalVocabulary.ActorSystem"/>, no human is credited with an act they never took),
    /// with <see cref="PressApprovalVocabulary.LapsedNote"/>. Bookkeeping only: no telemetry of its own (the settings change
    /// was the event; the author's action emits its own), and it is not counted in a settings save's <c>closedApprovals</c>.
    /// A lost slot means another write already moved the trail on: nothing to add.
    /// </summary>
    private async Task CloseLapsedAsync(ContentItem release, CancellationToken cancellationToken)
    {
        var read = await _trail.ReadTrailAsync(release.Id, cancellationToken);
        if (read.Latest is not { Kind: PressApprovalVocabulary.KindApprovalRequested, ApprovalId: { } approvalId } open)
        {
            return;
        }

        var time = await _clock.NowAsync(release.ExerciseId, cancellationToken);
        var row = new PressReleaseEvent
        {
            Id = Guid.NewGuid(),
            ExerciseId = release.ExerciseId,
            ContentItemId = release.Id,
            ApprovalId = approvalId,
            Sequence = read.NextSequence,
            Kind = PressApprovalVocabulary.KindClosed,
            OrgPersonaId = open.OrgPersonaId,
            ActingHumanId = PressApprovalVocabulary.SystemActingHumanId,
            ActorKind = PressApprovalVocabulary.ActorSystem,
            Note = PressApprovalVocabulary.LapsedNote,
            ScenarioTime = time.ScenarioTime,
            WallClock = time.WallClock,
            RequestedScenarioTime = open.RequestedScenarioTime,
            RequestedWallClock = open.RequestedWallClock,
            RequestedByHumanId = open.RequestedByHumanId,
            ReleaseVersion = open.ReleaseVersion,
        };
        if (await _trail.SlotTakenAsync(release.Id, row.Sequence, cancellationToken))
        {
            return;
        }

        _db.PressReleaseEvents.Add(row);
        try
        {
            await _db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException ex) when (PressApprovalJson.IsUniqueViolation(ex))
        {
            _db.Entry(row).State = EntityState.Detached;
        }
    }

    /// <summary>Whether the approved row's intent covers this publish or schedule exactly (CR-2).</summary>
    private async Task<bool> CoversAsync(PressReleaseEvent approved, ContentItem release, ReleaseApprovalIntent intent, CancellationToken cancellationToken)
    {
        var terms = ReleaseIntentTerms.FromStored(PressApprovalJson.Read<StoredIntent>(approved.IntentJson), release.Headline);
        var requested = ReleaseIntentTerms.FromRequest(intent, release.Headline);
        if (terms is null || requested is null)
        {
            return false;
        }

        var now = terms.Embargo is null ? DateTimeOffset.MinValue : (await _clock.NowAsync(release.ExerciseId, cancellationToken)).ScenarioTime;
        return ReleaseIntentTerms.Covers(terms, requested, now);
    }

    /// <summary>Writes the request at <paramref name="sequence"/>; null when another write took that slot first (nothing kept).</summary>
    private async Task<ReleaseApprovalDecision?> RequestAsync(
        ContentItem release,
        Guid org,
        string humanId,
        ReleaseApprovalIntent intent,
        PressApprovalRouting? routing,
        int sequence,
        CancellationToken cancellationToken)
    {
        var time = await _clock.NowAsync(release.ExerciseId, cancellationToken);
        var author = await _directory.DescribeAsync(humanId, cancellationToken);
        var approvalId = Guid.NewGuid();
        var row = new PressReleaseEvent
        {
            Id = approvalId,
            ExerciseId = release.ExerciseId,
            ContentItemId = release.Id,
            ApprovalId = approvalId,
            Sequence = sequence,
            Kind = PressApprovalVocabulary.KindApprovalRequested,
            OrgPersonaId = org,
            ActingHumanId = humanId,
            ActorKind = author.ActorKind,
            ScenarioTime = time.ScenarioTime,
            WallClock = time.WallClock,
            RequestedScenarioTime = time.ScenarioTime,
            RequestedWallClock = time.WallClock,
            RequestedByHumanId = humanId,
            ReleaseVersion = release.Version,
            IntentJson = PressApprovalJson.Write(new StoredIntent(
                intent.Action,
                string.Equals(intent.Action, ReleaseApprovalIntent.ActionSchedule, StringComparison.Ordinal) ? intent.ScenarioTime : null,
                intent.CrossPost,
                intent.CrossPost && !string.IsNullOrWhiteSpace(intent.CrossPostText) ? intent.CrossPostText.Trim() : null)),
            RoutingJson = routing is null ? null : PressApprovalJson.Write(routing),
            SnapshotJson = await ReleaseContentSnapshot.BuildAsync(_db, release, cancellationToken),
        };

        var caller = new ContentCaller { Origin = ChannelVocabulary.OriginParticipant, ActingHumanId = humanId };
        var telemetry = PressTelemetry.ForApproval(
            ChannelTelemetryEventTypes.PressApprovalRequested,
            new PressEventTarget(release.ExerciseId, release.Id, org),
            new PressApprovalFacts(approvalId, LatencySec: 0),
            caller,
            time);
        if (await _trail.SlotTakenAsync(release.Id, sequence, cancellationToken))
        {
            return null;
        }

        _db.PressReleaseEvents.Add(row);
        _db.TelemetryEvents.Add(telemetry);

        try
        {
            await _db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException ex) when (PressApprovalJson.IsUniqueViolation(ex))
        {
            // A racing write took the slot first: drop ours; the caller decides again on the trail as it is now.
            DetachStaged(row, telemetry);
            return null;
        }

        return ReleaseApprovalDecision.Hold(approvalId);
    }

    /// <summary>
    /// Detaches exactly this hold's two staged rows after a lost race (Gate-1 S-5), leaving anything else on the shared context
    /// (another caller's staged telemetry included) untouched.
    /// </summary>
    private void DetachStaged(PressReleaseEvent row, TelemetryEvent telemetry)
    {
        _db.Entry(row).State = EntityState.Detached;
        _db.Entry(telemetry).State = EntityState.Detached;
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Release {ReleaseId} of org {OrgPersonaId} needs approval but no approver is routed; it is held anyway.")]
    private partial void LogHeldWithoutRoute(Guid releaseId, Guid orgPersonaId);
}

namespace Pulse.WebApi.Features.Press.Evaluation;

using System.Globalization;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Kind;

/// <summary>
/// The evaluator read model of the press room (press-room story 12, #748; PRS-004, PRS-022, EVL-010 inputs): per release, the
/// first draft / first attachment / publish instants, the draft→publish and attach→publish durations, the revisions with
/// their humans, the input path, the embargo and approval trail (<see cref="IReleaseAuditReader"/>), the cross-post decision,
/// the per-human attribution behind the org handle, session-level views and E10's join keys. Read only; Scoped.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (XC-001).</b> The scope is <see cref="IExerciseContext"/> alone; an unresolved scope is
/// <see cref="ReleaseEvaluationOutcome.Unauthorized"/> (fail closed), and every read goes through the central exercise filter,
/// so another exercise's release id is the same <see cref="ReleaseEvaluationOutcome.NotFound"/> as an unknown one. The
/// endpoint's role gate (<see cref="PressEvaluatorRoleFilter"/>) admits evaluators and controllers only.
/// </para>
/// <para>
/// <b>Staff only (XC-002).</b> The DTOs carry wall-clock time and acting humans; they are never projected to a participant.
/// No absolute URL is built (FC-9.3). E5 computes no EVL metric: E10 joins on <see cref="ReleaseJoinKeysDto"/>.
/// </para>
/// </remarks>
public sealed partial class ReleaseEvaluationService
{
    private const string ArticleViewEventType = "article_view";

    /// <summary>
    /// The actor kind whose views count as <c>sessionViews</c> (cold review S-3): a reader session acting as itself. A staff
    /// preview, an engine, persona or system row does not; a shared read-only observer (stored as <c>system</c>, COR-015) is
    /// counted apart, as <c>observerSessionViews</c> (W-A).
    /// </summary>
    private const string ParticipantActorKind = "participant";

    /// <summary>
    /// The actor kind the ingest gives a shared read-only observer's view (COR-015): its <c>participant</c> claim is rewritten
    /// to <c>system</c>, and <c>actor.sessionId</c> is stamped with the persisted <see cref="Session.Id"/>.
    /// </summary>
    private const string ObserverActorKind = "system";

    /// <summary>
    /// The server-authoritative <see cref="Session.Kind"/> of a shared read-only observer (identity story 06; the value
    /// <c>TelemetryEnvelopeAuthority</c> and <c>SharedReadOnlyLoginService</c> test for).
    /// </summary>
    private const string ReadOnlySessionKind = "readonly";

    private static readonly string[] PublishEventTypes =
        [ContentTelemetry.PressRelease, ChannelTelemetryEventTypes.ContentPublished];

    /// <summary>The server events read beside the publish: the cross-post outcome, and the funnel's refused runner publish.</summary>
    private static readonly string[] SignalEventTypes =
        [PressTelemetry.CrossPostOutcomeEventType, ChannelTelemetryEventTypes.ContentScheduleFailed];

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly IReleaseAuditReader _audit;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The exercise-scoped unit of work.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope.</param>
    /// <param name="audit">The embargo/approval trail (story 06's table once wired; telemetry by default).</param>
    public ReleaseEvaluationService(PulseDbContext dbContext, IExerciseContext exerciseContext, IReleaseAuditReader audit)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(audit);
        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _audit = audit;
    }

    /// <summary><c>GET /api/press/evaluation/releases</c>: every release of the exercise, oldest draft first.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The list, or <see cref="ReleaseEvaluationOutcome.Unauthorized"/> without a scope.</returns>
    public async Task<ReleaseEvaluationResult<ReleaseEvaluationListDto>> ListAsync(CancellationToken cancellationToken = default)
    {
        if (!ScopeResolved())
        {
            return ReleaseEvaluationResult.Refused<ReleaseEvaluationListDto>(ReleaseEvaluationOutcome.Unauthorized);
        }

        var items = await Releases().OrderBy(i => i.CreatedScenarioTime).ThenBy(i => i.Id).ToListAsync(cancellationToken);
        var facts = await LoadAsync(items, cancellationToken);
        return ReleaseEvaluationResult.Ok(new ReleaseEvaluationListDto
        {
            Releases = items.Select(item => Project(item, facts)).ToList(),
            ApprovalsAvailable = _audit.ApprovalsAvailable,
        });
    }

    /// <summary><c>GET /api/press/evaluation/releases/{id}</c>: one release with its edit timeline.</summary>
    /// <param name="id">The release id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The release, or the bare <see cref="ReleaseEvaluationOutcome.NotFound"/> (unknown, other exercise, deleted, not a release).</returns>
    public async Task<ReleaseEvaluationResult<ReleaseEvaluationDetailDto>> GetAsync(Guid id, CancellationToken cancellationToken = default)
    {
        if (!ScopeResolved())
        {
            return ReleaseEvaluationResult.Refused<ReleaseEvaluationDetailDto>(ReleaseEvaluationOutcome.Unauthorized);
        }

        if (await Releases().FirstOrDefaultAsync(i => i.Id == id, cancellationToken) is not { } item)
        {
            return ReleaseEvaluationResult.Refused<ReleaseEvaluationDetailDto>(ReleaseEvaluationOutcome.NotFound);
        }

        var facts = await LoadAsync([item], cancellationToken);
        var states = await StatesAsync(item, facts, cancellationToken);
        var revisions = facts.RevisionsOf(item.Id);
        var timeline = revisions
            .Select((revision, index) => new ReleaseTimelineEntryDto
            {
                Number = revision.Number,
                Kind = revision.Kind,
                At = EvaluationInstantDto.From(revision.ScenarioTime, revision.WallClock),
                ActingHumanId = revision.ActingHumanId,
                Visible = revision.Visible,
                Note = revision.Note,
                Change = ReleaseEditDiff.Summarize(states[index], states[index + 1]),
            })
            .ToList();

        return ReleaseEvaluationResult.Ok(new ReleaseEvaluationDetailDto
        {
            Release = Project(item, facts),
            ApprovalsAvailable = _audit.ApprovalsAvailable,
            Timeline = timeline,
        });
    }

    /// <summary>
    /// <c>GET /api/press/evaluation/releases/{id}/revisions/{number}</c>: the full before/after snapshots of one revision (the
    /// snapshot diff on demand, PRS-004).
    /// </summary>
    /// <param name="id">The release id.</param>
    /// <param name="number">The revision number.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The diff, or the bare <see cref="ReleaseEvaluationOutcome.NotFound"/>.</returns>
    public async Task<ReleaseEvaluationResult<ReleaseRevisionDiffDto>> GetRevisionAsync(
        Guid id, int number, CancellationToken cancellationToken = default)
    {
        if (!ScopeResolved())
        {
            return ReleaseEvaluationResult.Refused<ReleaseRevisionDiffDto>(ReleaseEvaluationOutcome.Unauthorized);
        }

        if (await Releases().FirstOrDefaultAsync(i => i.Id == id, cancellationToken) is not { } item)
        {
            return ReleaseEvaluationResult.Refused<ReleaseRevisionDiffDto>(ReleaseEvaluationOutcome.NotFound);
        }

        var revisions = await RevisionsQuery([item.Id]).ToListAsync(cancellationToken);
        var index = revisions.FindIndex(r => r.Number == number);
        if (index < 0)
        {
            return ReleaseEvaluationResult.Refused<ReleaseRevisionDiffDto>(ReleaseEvaluationOutcome.NotFound);
        }

        var revision = revisions[index];
        var before = ReleaseEditDiff.Parse(revision.SnapshotJson);
        var after = index + 1 < revisions.Count
            ? ReleaseEditDiff.Parse(revisions[index + 1].SnapshotJson)
            : ReleaseEditDiff.CurrentSnapshot(item, await MediaAsync(item.Id, cancellationToken));

        return ReleaseEvaluationResult.Ok(new ReleaseRevisionDiffDto
        {
            ReleaseId = item.Id.ToString(),
            Number = revision.Number,
            Kind = revision.Kind,
            At = EvaluationInstantDto.From(revision.ScenarioTime, revision.WallClock),
            ActingHumanId = revision.ActingHumanId,
            Change = ReleaseEditDiff.Summarize(before, after),
            Before = before,
            After = after,
        });
    }

    private bool ScopeResolved() => _exerciseContext.CurrentExerciseId is { } scope && scope != Guid.Empty;

    /// <summary>
    /// Every release in the scope, soft-deleted ones included (cold review S-2; XC-010 keeps releases for the AAR). Through
    /// <see cref="PulseDbContext.IncludingSoftDeleted{TEntity}"/>, which re-applies the fail-closed exercise predicate: never a
    /// bare <c>IgnoreQueryFilters()</c>.
    /// </summary>
    private IQueryable<ContentItem> Releases() => _dbContext.IncludingSoftDeleted<ContentItem>()
        .AsNoTracking()
        .Where(i => i.ChannelId == ChannelVocabulary.Press && i.Kind == ChannelVocabulary.KindRelease);

    private IQueryable<ContentItemRevision> RevisionsQuery(List<Guid> ids) => _dbContext.ContentItemRevisions
        .AsNoTracking()
        .Where(r => ids.Contains(r.ContentItemId))
        .OrderBy(r => r.ContentItemId)
        .ThenBy(r => r.Number);

    private Task<List<ContentItemMedia>> MediaAsync(Guid itemId, CancellationToken cancellationToken) => _dbContext.ContentItemMedia
        .AsNoTracking()
        .Where(row => row.ContentItemId == itemId)
        .OrderBy(row => row.SortOrder)
        .ToListAsync(cancellationToken);

    /// <summary>
    /// The release's states around its revisions: <c>states[k]</c> is the release before revision <c>k + 1</c> (its snapshot),
    /// and the last entry is the release as it is now. So revision <c>k + 1</c> changed <c>states[k]</c> into <c>states[k + 1]</c>.
    /// </summary>
    private async Task<List<JsonObject>> StatesAsync(ContentItem item, ReleaseFacts facts, CancellationToken cancellationToken)
    {
        var states = facts.RevisionsOf(item.Id).Select(r => ReleaseEditDiff.Parse(r.SnapshotJson)).ToList();
        states.Add(ReleaseEditDiff.CurrentSnapshot(item, await MediaAsync(item.Id, cancellationToken)));
        return states;
    }

    private async Task<ReleaseFacts> LoadAsync(IReadOnlyCollection<ContentItem> items, CancellationToken cancellationToken)
    {
        var ids = items.Select(i => i.Id).ToList();
        if (ids.Count == 0)
        {
            return ReleaseFacts.Empty;
        }

        var idStrings = ids.Select(id => id.ToString()).ToList();
        var revisions = await RevisionsQuery(ids).ToListAsync(cancellationToken);

        var publishEvents = await _dbContext.TelemetryEvents
            .AsNoTracking()
            .Where(e => e.Channel == PressTelemetry.Channel
                && PublishEventTypes.Contains(e.EventType)
                && idStrings.Contains(e.Target!.EntityId!))
            .Select(e => new PublishEvent(e.EventType, e.Target!.EntityId!, e.Actor.ActingHumanId, e.Payload, e.WallClockTime))
            .ToListAsync(cancellationToken);

        var signals = await _dbContext.TelemetryEvents
            .AsNoTracking()
            .Where(e => e.Channel == PressTelemetry.Channel
                && SignalEventTypes.Contains(e.EventType)
                && idStrings.Contains(e.Target!.EntityId!))
            .Select(e => new SignalEvent(e.EventType, e.Target!.EntityId!, e.Actor.ActingHumanId, e.Payload, e.ScenarioTime, e.WallClockTime))
            .ToListAsync(cancellationToken);

        // Counted in memory: one short id per view, and no GROUP BY over the owned Target columns to depend on.
        var viewTargets = await _dbContext.TelemetryEvents
            .AsNoTracking()
            .Where(e => e.EventType == ArticleViewEventType
                && e.Channel == PressTelemetry.Channel
                && e.Actor.Kind == ParticipantActorKind
                && idStrings.Contains(e.Target!.EntityId!))
            .Select(e => e.Target!.EntityId!)
            .ToListAsync(cancellationToken);

        // Shared read-only observers (COR-015, the largest reach cohort): kept apart from reader sessions, counted the same way
        // (one per row). Classified by the SERVER's record, never the body (fold W-2): actor.kind and payload.sessionLevel are
        // client-supplied, but the ingest stamps actor.sessionId with the caller's persisted Session.Id, so a row counts only
        // when that session is a readonly session bound to this exercise. A participant posting kind 'system' with
        // sessionLevel true carries its own participant session id, and is not counted.
        var observerCandidates = await _dbContext.TelemetryEvents
            .AsNoTracking()
            .Where(e => e.EventType == ArticleViewEventType
                && e.Channel == PressTelemetry.Channel
                && e.Actor.Kind == ObserverActorKind
                && e.Actor.SessionId != null
                && e.Actor.SessionId != string.Empty
                && idStrings.Contains(e.Target!.EntityId!))
            .Select(e => new { EntityId = e.Target!.EntityId!, SessionId = e.Actor.SessionId! })
            .ToListAsync(cancellationToken);
        var observerViews = await ReadOnlySessionViewsAsync(
            observerCandidates.Select(view => (view.EntityId, view.SessionId)).ToList(), cancellationToken);

        var audit = await _audit.ReadAsync(ids, cancellationToken);

        var humans = items.Select(i => i.ActingHumanId)
            .Concat(revisions.Select(r => r.ActingHumanId))
            .Concat(publishEvents.Select(e => e.ActingHumanId))
            .Concat(audit.Values.SelectMany(t => t.Embargo.Select(e => e.ActingHumanId)))
            .Concat(signals.Select(e => e.ActingHumanId))
            .Concat(audit.Values.SelectMany(t => t.Approvals.SelectMany(a => new[] { a.ActingHumanId, a.ApproverHumanId })))
            .Where(h => !string.IsNullOrWhiteSpace(h))
            .Select(h => h!)
            .Distinct(StringComparer.Ordinal)
            .ToList();
        var names = humans.Count == 0
            ? []
            : (await _dbContext.Accounts
                .AsNoTracking()
                .Where(a => a.ActingHumanId != null && humans.Contains(a.ActingHumanId))
                .Select(a => new { a.ActingHumanId, a.DisplayName })
                .ToListAsync(cancellationToken))
                .GroupBy(a => a.ActingHumanId!, StringComparer.Ordinal)
                .ToDictionary(g => g.Key, g => (string?)g.First().DisplayName, StringComparer.Ordinal);

        return new ReleaseFacts(
            revisions.GroupBy(r => r.ContentItemId).ToDictionary(g => g.Key, g => g.ToList()),
            publishEvents
                .Where(e => Guid.TryParse(e.EntityId, out _))
                .GroupBy(e => Guid.Parse(e.EntityId))
                .ToDictionary(g => g.Key, g => g.OrderBy(e => e.WallClockTime).ToList()),
            Counts(viewTargets),
            Counts(observerViews),
            audit,
            names,
            signals
                .Where(e => Guid.TryParse(e.EntityId, out _))
                .GroupBy(e => Guid.Parse(e.EntityId))
                .ToDictionary(g => g.Key, g => g.OrderBy(e => e.WallClockTime).ToList()));
    }

    /// <summary>
    /// The candidates' target ids whose stamped session is a <c>readonly</c> session bound to the current exercise. Sessions are
    /// deliberately unscoped (an auth-layer record with no participant-visible content), so the exercise bound is explicit
    /// here; only ids are read.
    /// </summary>
    private async Task<List<string>> ReadOnlySessionViewsAsync(
        List<(string EntityId, string SessionId)> candidates, CancellationToken cancellationToken)
    {
        var sessionIds = candidates
            .Select(view => Guid.TryParse(view.SessionId, out var id) ? id : Guid.Empty)
            .Where(id => id != Guid.Empty)
            .Distinct()
            .ToList();
        if (sessionIds.Count == 0 || _exerciseContext.CurrentExerciseId is not { } scope || scope == Guid.Empty)
        {
            return [];
        }

        var readOnly = (await _dbContext.Sessions
            .AsNoTracking()
            .Where(session => sessionIds.Contains(session.Id) && session.Kind == ReadOnlySessionKind && session.ExerciseId == scope)
            .Select(session => session.Id)
            .ToListAsync(cancellationToken))
            .ToHashSet();

        return candidates
            .Where(view => Guid.TryParse(view.SessionId, out var id) && readOnly.Contains(id))
            .Select(view => view.EntityId)
            .ToList();
    }

    private static Dictionary<Guid, int> Counts(List<string> targets) => targets
        .Where(target => Guid.TryParse(target, out _))
        .GroupBy(target => Guid.Parse(target))
        .ToDictionary(g => g.Key, g => g.Count());

    private static ReleaseEvaluationDto Project(ContentItem item, ReleaseFacts facts)
    {
        var stored = ReleasePayloadReader.TryParseObject(item.PayloadJson);
        var payload = stored is null ? null : ReleasePayloadReader.Read(stored, fromStore: true, []);
        var orgPersonaId = payload?.OrgPersonaId.ToString();
        var revisions = facts.RevisionsOf(item.Id);
        var publishes = facts.PublishesOf(item.Id);
        var trail = facts.Audit.TryGetValue(item.Id, out var found) ? found : ReleaseAuditTrail.Empty;

        var firstDraft = (item.CreatedScenarioTime, item.CreatedWallClock);
        (DateTimeOffset Scenario, DateTimeOffset Wall)? published =
            item.PublishedScenarioTime is { } ps && item.PublishedWallClock is { } pw ? (ps, pw) : null;
        var firstAttachment = FirstAttachment(item, revisions);
        var approvalLatency = trail.Approvals.LastOrDefault(a => a.Kind == ReleaseAuditKinds.ApprovalApproved)?.LatencySec;
        var lastRelease = publishes.LastOrDefault(e => e.EventType == ContentTelemetry.PressRelease);
        var signals = facts.SignalsOf(item.Id);

        var embargo = Embargo(trail, signals);
        var approvals = trail.Approvals.Select(a => new ReleaseApprovalEventDto
        {
            Kind = a.Kind,
            ApprovalId = a.ApprovalId.ToString(),
            At = EvaluationInstantDto.From(a.ScenarioTime, a.WallClock),
            ActingHumanId = a.ActingHumanId,
            ApproverHumanId = a.ApproverHumanId,
            LatencySec = a.LatencySec,
            NoteLength = a.NoteLength,
        }).ToList();

        return new ReleaseEvaluationDto
        {
            ReleaseId = item.Id.ToString(),
            OrgPersonaId = orgPersonaId,
            OrgName = payload?.OrgName,
            Headline = item.Headline,
            Status = item.Status,
            Deleted = item.DeletedAt is not null,
            InputPath = payload?.InputPath,
            FirstDraft = EvaluationInstantDto.From(firstDraft.CreatedScenarioTime, firstDraft.CreatedWallClock),
            FirstAttachment = firstAttachment is { } attached ? EvaluationInstantDto.From(attached.Scenario, attached.Wall) : null,
            Published = published is { } at ? EvaluationInstantDto.From(at.Scenario, at.Wall) : null,
            DraftToPublish = published is { } end ? EvaluationDurationDto.Between(firstDraft, end) : null,
            AttachToPublish = published is { } attachEnd && firstAttachment is { } attachStart
                ? EvaluationDurationDto.Between(attachStart, attachEnd)
                : null,
            RevisionCount = revisions.Count,
            Revisions = Entries(revisions),
            Embargo = embargo,
            Approvals = approvals,
            CrossPost = CrossPost(item, lastRelease, signals),
            Attribution = Attribution(item, revisions, publishes, trail, facts.Names),
            Views = new ReleaseViewsDto
            {
                SessionViews = facts.Views.GetValueOrDefault(item.Id),
                ObserverSessionViews = facts.ObserverViews.GetValueOrDefault(item.Id),
            },
            JoinKeys = JoinKeys(item, orgPersonaId, published, approvalLatency),
        };
    }

    private static List<ReleaseRevisionEntryDto> Entries(List<ContentItemRevision> revisions) => revisions
        .Select(r => new ReleaseRevisionEntryDto
        {
            Number = r.Number,
            Kind = r.Kind,
            At = EvaluationInstantDto.From(r.ScenarioTime, r.WallClock),
            ActingHumanId = r.ActingHumanId,
        })
        .ToList();

    /// <summary>
    /// When a PDF was first attached: the creation when the release was created with one, else the first revision whose
    /// resulting state has one (story 04 makes the first attach its own <c>edit</c> revision, FU-9). Null when none ever was.
    /// </summary>
    private static (DateTimeOffset Scenario, DateTimeOffset Wall)? FirstAttachment(ContentItem item, List<ContentItemRevision> revisions)
    {
        var created = (item.CreatedScenarioTime, item.CreatedWallClock);
        var current = new JsonObject { ["payload"] = ReleasePayloadReader.TryParseObject(item.PayloadJson) };
        if (revisions.Count == 0)
        {
            return ReleaseEditDiff.HasDocument(current) ? created : null;
        }

        if (ReleaseEditDiff.HasDocument(ReleaseEditDiff.Parse(revisions[0].SnapshotJson)))
        {
            return created;
        }

        for (var k = 0; k < revisions.Count; k++)
        {
            var after = k + 1 < revisions.Count ? ReleaseEditDiff.Parse(revisions[k + 1].SnapshotJson) : current;
            if (ReleaseEditDiff.HasDocument(after))
            {
                return (revisions[k].ScenarioTime, revisions[k].WallClock);
            }
        }

        return null;
    }

    private static ReleaseCrossPostDecisionDto CrossPost(ContentItem item, PublishEvent? lastRelease, List<SignalEvent> signals)
    {
        var outcome = TelemetryReleaseAuditReader.TryParse(
            signals.LastOrDefault(e => e.EventType == PressTelemetry.CrossPostOutcomeEventType)?.Payload);
        return new()
        {
            Requested = TelemetryReleaseAuditReader.ReadBool(TelemetryReleaseAuditReader.TryParse(lastRelease?.Payload), "crossPost"),
            Posted = item.PairedPostId is not null,
            Outcome = TelemetryReleaseAuditReader.ReadString(outcome, "outcome"),
            Reason = TelemetryReleaseAuditReader.ReadString(outcome, "reason"),
        };
    }

    /// <summary>
    /// The embargo trail: the audit seam's set/cancel entries, plus a <c>refused</c> entry for each funnel
    /// <c>content_schedule_failed</c> (the embargo came due and the runner's publish was refused; no <c>press_*</c> event is
    /// emitted for it). A refused entry carries the funnel's staff-only reason and the due time the funnel itself recorded in
    /// it (cold review W-3): a staff unschedule or reschedule emits no <c>press_embargo_*</c> event, so the last embargo set
    /// is not a safe guess. An unreadable due time is null, never a guess.
    /// </summary>
    private static List<ReleaseEmbargoEventDto> Embargo(ReleaseAuditTrail trail, List<SignalEvent> signals)
    {
        var entries = trail.Embargo
            .Select(e => (e.WallClock, Dto: new ReleaseEmbargoEventDto
            {
                Kind = e.Kind,
                ScheduledScenarioTime = e.ScheduledScenarioTime is { } at ? EvaluationInstantDto.Iso(at) : null,
                At = EvaluationInstantDto.From(e.ScenarioTime, e.WallClock),
                ActingHumanId = e.ActingHumanId,
                ApproversNotified = e.ApproversNotified,
                Reason = null,
            }))
            .ToList();

        foreach (var refused in signals.Where(e => e.EventType == ChannelTelemetryEventTypes.ContentScheduleFailed))
        {
            var reason = TelemetryReleaseAuditReader.ReadString(TelemetryReleaseAuditReader.TryParse(refused.Payload), "error");
            entries.Add((refused.WallClockTime, new ReleaseEmbargoEventDto
            {
                Kind = ReleaseAuditKinds.EmbargoRefused,
                ScheduledScenarioTime = RefusedDueTime(reason) is { } due ? EvaluationInstantDto.Iso(due) : null,
                At = EvaluationInstantDto.From(refused.ScenarioTime, refused.WallClockTime),
                ActingHumanId = refused.ActingHumanId,
                ApproversNotified = null,
                Reason = reason,
            }));
        }

        return entries.OrderBy(e => e.WallClock).Select(e => e.Dto).ToList();
    }

    private static ReleaseJoinKeysDto JoinKeys(
        ContentItem item, string? orgPersonaId, (DateTimeOffset Scenario, DateTimeOffset Wall)? published, double? approvalLatency) => new()
    {
        ReleaseId = item.Id.ToString(),
        OrgPersonaId = orgPersonaId,
        PublishedScenarioTime = published is { } p ? EvaluationInstantDto.Iso(p.Scenario) : null,
        ApprovalLatencySec = approvalLatency,
        InjectId = item.InjectId?.ToString(),
    };

    private static List<ReleaseHumanAttributionDto> Attribution(
        ContentItem item,
        List<ContentItemRevision> revisions,
        List<PublishEvent> publishes,
        ReleaseAuditTrail trail,
        IReadOnlyDictionary<string, string?> names)
    {
        var actions = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
        void Add(string? human, string action)
        {
            if (string.IsNullOrWhiteSpace(human))
            {
                return;
            }

            if (!actions.TryGetValue(human, out var set))
            {
                set = new HashSet<string>(StringComparer.Ordinal);
                actions[human] = set;
            }

            set.Add(action);
        }

        Add(item.ActingHumanId, ReleaseAttributionActions.Drafted);
        foreach (var revision in revisions)
        {
            Add(
                revision.ActingHumanId,
                revision.Kind == ChannelVocabulary.RevisionEdit ? ReleaseAttributionActions.Edited : ReleaseAttributionActions.Revised);
        }

        // Cold review W-2: a restore is the funnel's content_published too (action "restore"), but it is not a publish.
        foreach (var publish in publishes)
        {
            Add(publish.ActingHumanId, IsRestore(publish) ? ReleaseAttributionActions.Restored : ReleaseAttributionActions.Published);
        }

        foreach (var entry in trail.Embargo)
        {
            Add(entry.ActingHumanId, ReleaseAttributionActions.Embargoed);
        }

        foreach (var entry in trail.Approvals)
        {
            Add(entry.ActingHumanId, ReleaseAttributionActions.Approval);
            Add(entry.ApproverHumanId, ReleaseAttributionActions.Approval);
        }

        return actions
            .OrderBy(pair => pair.Key, StringComparer.Ordinal)
            .Select(pair => new ReleaseHumanAttributionDto
            {
                ActingHumanId = pair.Key,
                DisplayName = names.GetValueOrDefault(pair.Key),
                Actions = ReleaseAttributionActions.Ordered.Where(pair.Value.Contains).ToList(),
            })
            .ToList();
    }

    /// <summary>
    /// The due time the funnel wrote into a refused runner publish's <c>lastError</c>
    /// (<c>"Scheduled publish for {yyyy-MM-ddTHH:mm:ssZ} was refused: ..."</c>, <c>ContentPublishService.RecordScheduleFailureAsync</c>),
    /// as a UTC instant; null when the text does not carry one.
    /// </summary>
    /// <param name="reason">The <c>content_schedule_failed</c> <c>payload.error</c>.</param>
    /// <returns>The instant that came due, or null.</returns>
    internal static DateTimeOffset? RefusedDueTime(string? reason) =>
        reason is not null
        && RefusedDuePrefix().Match(reason) is { Success: true } match
        && DateTimeOffset.TryParseExact(
            match.Groups["due"].Value,
            "yyyy-MM-dd'T'HH:mm:ss'Z'",
            CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal,
            out var due)
            ? due
            : null;

    [GeneratedRegex(@"\AScheduled publish for (?<due>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z) was refused: ", RegexOptions.CultureInvariant)]
    private static partial Regex RefusedDuePrefix();

    private static bool IsRestore(PublishEvent publish) =>
        publish.EventType == ChannelTelemetryEventTypes.ContentPublished
        && TelemetryReleaseAuditReader.ReadString(TelemetryReleaseAuditReader.TryParse(publish.Payload), "action")
            == ContentTransitions.Restore;

    private sealed record PublishEvent(string EventType, string EntityId, string? ActingHumanId, string? Payload, DateTimeOffset WallClockTime);

    private sealed record SignalEvent(
        string EventType, string EntityId, string? ActingHumanId, string? Payload, DateTimeOffset ScenarioTime, DateTimeOffset WallClockTime);

    private sealed record ReleaseFacts(
        Dictionary<Guid, List<ContentItemRevision>> Revisions,
        Dictionary<Guid, List<PublishEvent>> Publishes,
        Dictionary<Guid, int> Views,
        Dictionary<Guid, int> ObserverViews,
        IReadOnlyDictionary<Guid, ReleaseAuditTrail> Audit,
        IReadOnlyDictionary<string, string?> Names,
        Dictionary<Guid, List<SignalEvent>> Signals)
    {
        public static ReleaseFacts Empty { get; } =
            new([], [], [], [], new Dictionary<Guid, ReleaseAuditTrail>(), new Dictionary<string, string?>(), []);

        public List<SignalEvent> SignalsOf(Guid id) => Signals.TryGetValue(id, out var list) ? list : [];

        public List<ContentItemRevision> RevisionsOf(Guid id) => Revisions.TryGetValue(id, out var list) ? list : [];

        public List<PublishEvent> PublishesOf(Guid id) => Publishes.TryGetValue(id, out var list) ? list : [];
    }
}

/// <summary>Why an evaluation read did (or did not) answer.</summary>
public enum ReleaseEvaluationOutcome
{
    /// <summary>The read answered.</summary>
    Ok,

    /// <summary>No exercise scope is resolved (fail closed): 401.</summary>
    Unauthorized,

    /// <summary>The release (or revision) is not in this exercise: the bare 404.</summary>
    NotFound,
}

/// <summary>The outcome of an evaluation read, with its value when it answered.</summary>
/// <typeparam name="T">The DTO.</typeparam>
public sealed record ReleaseEvaluationResult<T>
    where T : class
{
    /// <summary>The outcome.</summary>
    public required ReleaseEvaluationOutcome Outcome { get; init; }

    /// <summary>The value when <see cref="Outcome"/> is <see cref="ReleaseEvaluationOutcome.Ok"/>.</summary>
    public T? Value { get; init; }
}

/// <summary>Factories for <see cref="ReleaseEvaluationResult{T}"/>.</summary>
public static class ReleaseEvaluationResult
{
    /// <summary>An answer.</summary>
    /// <typeparam name="T">The DTO.</typeparam>
    /// <param name="value">The DTO.</param>
    /// <returns>The result.</returns>
    public static ReleaseEvaluationResult<T> Ok<T>(T value)
        where T : class
    {
        ArgumentNullException.ThrowIfNull(value);
        return new() { Outcome = ReleaseEvaluationOutcome.Ok, Value = value };
    }

    /// <summary>A refusal (no scope, or not found).</summary>
    /// <typeparam name="T">The DTO.</typeparam>
    /// <param name="outcome">Why.</param>
    /// <returns>The result.</returns>
    public static ReleaseEvaluationResult<T> Refused<T>(ReleaseEvaluationOutcome outcome)
        where T : class => new() { Outcome = outcome };
}

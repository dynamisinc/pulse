namespace Pulse.WebApi.Features.Press.Publishing;

using System.Globalization;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Press.Approval;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Kind;

/// <summary>
/// The verbs that make a release visible (press-room story 05, #741; PRS-003, PRS-005, PRS-013, PRS-022, D4-002..004):
/// publish now, embargo (schedule), cancel the embargo (unschedule), revise after publish, and the cross-post preview. Every
/// state change goes through the F04 funnel (<see cref="IContentPublishService"/>) as an <c>origin: participant</c> caller
/// acting as the session's human; this service never writes a <c>ContentItem</c> row. Scoped, like the
/// <see cref="PulseDbContext"/> it shares with the funnel.
/// </summary>
/// <remarks>
/// <para>
/// <b>Who may.</b> Every verb resolves the release with <see cref="ReleaseAuthorService.ResolveReleaseAsync"/> (story 04's
/// visibility rule: a release of an org the human may release as, in the resolved exercise); anything else is the one bare
/// 404, identical for an unknown, cross-exercise, deleted or other-org id (XC-001). There is NO retract verb (Q6).
/// </para>
/// <para>
/// <b>Order of refusals.</b> 401 (no scope / human) → 404 (not visible) → 400 (no body, no <c>confirmed: true</c> (D4-002), no
/// <c>version</c>, a bad embargo time or cross-post text, a staff-only revision kind) → 409 (an illegal transition, then a
/// stale version; with the release as it is now) → the approval gate (<see cref="IReleaseApprovalGate"/>, 202 on a hold) →
/// the funnel. Nothing changes before the gate passes.
/// </para>
/// <para>
/// <b>Telemetry (XC-004).</b> A publish emits exactly ONE <c>press_release</c>, and it is the funnel's (FC-6, never also
/// <c>content_published</c>), with the PC-5 payload the release descriptor supplies (<see cref="ReleasePublishTelemetry"/>).
/// Schedule and unschedule add ONE <c>press_embargo_set</c> / <c>press_embargo_cancelled</c> to the funnel's own
/// <c>content_scheduled</c> (which the F05 runner reads to act as the scheduling human), committed in one transaction with
/// the state change. A revise is the funnel's <c>content_revised</c> only.
/// </para>
/// <para>
/// <b>Cross-post (PRS-013, D4-004).</b> Explicit options are ALWAYS passed: <c>pairedPost</c> only when the request carries
/// <c>crossPost</c>, else an empty set, so an earlier schedule's persisted decision is never replayed by a publish-now. A
/// failed post never blocks the publish; the result reports it.
/// </para>
/// </remarks>
public sealed partial class ReleasePublishService
{
    /// <summary>The 400 when the body is missing.</summary>
    public const string BodyRequiredMessage = "A request body is required.";

    /// <summary>The 400 when a publish or schedule is not confirmed (D4-002).</summary>
    public const string ConfirmRequiredMessage = "Confirm the release first: send confirmed: true.";

    /// <summary>The 400 when cancelling an embargo is not confirmed (D4-002).</summary>
    public const string ConfirmCancelRequiredMessage = "Confirm cancelling the embargo first: send confirmed: true.";

    /// <summary>The 400 when <c>version</c> is missing.</summary>
    public const string VersionRequiredMessage = "version is required: send the version of the release you confirmed.";

    /// <summary>The 409 when the confirmed version is not the current one.</summary>
    public const string StaleVersionMessage = ContentPublishService.StaleVersionMessage;

    /// <summary>The 400 when the embargo time is missing or not an ISO-8601 instant with an offset.</summary>
    public const string ScenarioTimeMessage = "scenarioTime must be an ISO-8601 instant with an offset (for example 2033-09-04T14:00:00Z).";

    /// <summary>The 400 when the embargo time is before the current scenario time.</summary>
    public const string ScenarioTimePastMessage = "The embargo time cannot be earlier than the current scenario time.";

    /// <summary>The 400 for cross-post text over the cap.</summary>
    public const string CrossPostTextTooLongMessage = "The cross-post text must be at most 280 characters.";

    /// <summary>The 400 for a revision kind a participant may not use.</summary>
    public const string ReviseKindMessage =
        "A published release is revised as an update. Corrections and silent rewrites are made by exercise staff.";

    /// <summary>The 400 when a revise carries no fields.</summary>
    public const string ReviseFieldsRequiredMessage = "fields is required: send the release as revised.";

    /// <summary>The most code points of cross-post text (the composer's and the poster's rule).</summary>
    public const int MaxCrossPostCodePoints = PressVocabulary.CrossPostTextMaxLength;

    private const string FallbackTimeZone = "UTC";

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly IContentPublishService _funnel;
    private readonly ReleaseAuthorService _authors;
    private readonly IReleaseApprovalGate _gate;
    private readonly IPressApprovalSettings _approvalSettings;
    private readonly IApprovalNotifier _notifier;
    private readonly IPressAuditTrail _audit;
    private readonly IReleaseApprovalStates _approvalStates;
    private readonly ContentProjector _projector;
    private readonly ParticipantContentProjector _linkCards;
    private readonly IExerciseClock _clock;
    private readonly ExerciseFactsReader _exerciseFacts;
    private readonly TimeProvider _time;
    private readonly ILogger<ReleasePublishService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The exercise-scoped unit of work (shared with the funnel).</param>
    /// <param name="exerciseContext">The server-resolved exercise scope.</param>
    /// <param name="funnel">The F04 publish funnel.</param>
    /// <param name="authors">Story 04's author service: the visibility rule and the author view.</param>
    /// <param name="gate">The release approval gate (story 06; pass-through by default).</param>
    /// <param name="approvalSettings">Whether approval is on for an org (story 06; off by default).</param>
    /// <param name="notifier">Tells approvers of a cancelled embargo (story 06; no-op by default).</param>
    /// <param name="audit">The release audit trail (story 06; no-op by default).</param>
    /// <param name="approvalStates">Story 06: each release's approval phase (a funnel hold on a pending release is the 202).</param>
    /// <param name="projector">The funnel's staff projector (the author view is built from it).</param>
    /// <param name="linkCards">F06's participant projector: the link card the cross-post carries.</param>
    /// <param name="clock">The native scenario clock (COR-053).</param>
    /// <param name="exerciseFacts">The exercise's time zone and stored scenario instant.</param>
    /// <param name="time">The server wall clock.</param>
    /// <param name="logger">Diagnostics.</param>
    public ReleasePublishService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        IContentPublishService funnel,
        ReleaseAuthorService authors,
        IReleaseApprovalGate gate,
        IPressApprovalSettings approvalSettings,
        IApprovalNotifier notifier,
        IPressAuditTrail audit,
        IReleaseApprovalStates approvalStates,
        ContentProjector projector,
        ParticipantContentProjector linkCards,
        IExerciseClock clock,
        ExerciseFactsReader exerciseFacts,
        TimeProvider time,
        ILogger<ReleasePublishService> logger)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(funnel);
        ArgumentNullException.ThrowIfNull(authors);
        ArgumentNullException.ThrowIfNull(gate);
        ArgumentNullException.ThrowIfNull(approvalSettings);
        ArgumentNullException.ThrowIfNull(notifier);
        ArgumentNullException.ThrowIfNull(audit);
        ArgumentNullException.ThrowIfNull(approvalStates);
        ArgumentNullException.ThrowIfNull(projector);
        ArgumentNullException.ThrowIfNull(linkCards);
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(exerciseFacts);
        ArgumentNullException.ThrowIfNull(time);
        ArgumentNullException.ThrowIfNull(logger);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _funnel = funnel;
        _authors = authors;
        _gate = gate;
        _approvalSettings = approvalSettings;
        _notifier = notifier;
        _audit = audit;
        _approvalStates = approvalStates;
        _projector = projector;
        _linkCards = linkCards;
        _clock = clock;
        _exerciseFacts = exerciseFacts;
        _time = time;
        _logger = logger;
    }

    /// <summary>
    /// <c>POST /api/press/releases/{id}/publish</c>: publish now (PRS-022). Consults the approval gate, then publishes through
    /// the funnel (scenario time from the exercise clock, <c>ContentPublished</c> push, observers, the one <c>press_release</c>).
    /// </summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="id">The release id.</param>
    /// <param name="request">The untrusted request.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>200 with the published release and the cross-post status, 202 on a hold, or the refusal.</returns>
    public async Task<ReleasePublishResult<ReleaseActionResultDto>> PublishAsync(
        string humanId, Guid id, ReleasePublishRequest? request, CancellationToken cancellationToken = default)
    {
        var resolved = await ResolveAsync(humanId, id, cancellationToken);
        if (resolved.Refusal is { } refusal)
        {
            return refusal;
        }

        var release = resolved.Release!;
        if (request is null)
        {
            return Invalid(BodyRequiredMessage);
        }

        if (request.Confirmed != true)
        {
            return Invalid(ConfirmRequiredMessage);
        }

        if (request.Version is not { } version)
        {
            return Invalid(VersionRequiredMessage);
        }

        if (WhyCrossPostInvalid(request.CrossPost) is { } crossPostError)
        {
            return Invalid(crossPostError);
        }

        var check = await TrackedCheckAsync(release, ContentTransitions.Publish, version, cancellationToken);
        if (check.Refusal is { } conflict)
        {
            return conflict;
        }

        var intent = new ReleaseApprovalIntent
        {
            Action = ReleaseApprovalIntent.ActionPublish,
            CrossPost = request.CrossPost is not null,
            CrossPostText = request.CrossPost?.Text,
        };
        if (await HeldAsync(release, humanId, intent, cancellationToken) is { } held)
        {
            return held;
        }

        if (await StillTrackedAsync(check.Item!, version, cancellationToken) is { } lost)
        {
            return lost;
        }

        var options = Options(request.CrossPost, check.Item!.Headline);
        var result = await _funnel.PublishAsync(release.Item.Id, options, Caller(humanId), cancellationToken);
        if (result.Outcome != ContentPublishOutcome.Ok || result.Item is not { } published)
        {
            return await FailedAsync(release.Item.Id, result, cancellationToken);
        }

        return await ActionResultAsync(published, PairedPostStatus(options, result.SideEffectWarnings), cancellationToken);
    }

    /// <summary>
    /// <c>POST /api/press/releases/{id}/schedule</c>: embargo until a scenario time (PRS-003). Consults the approval gate, then
    /// schedules through the funnel, which persists the cross-post decision for the F05 runner, and emits one
    /// <c>press_embargo_set</c> in the same transaction.
    /// </summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="id">The release id.</param>
    /// <param name="request">The untrusted request.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>200 with the scheduled release, 202 on a hold, or the refusal.</returns>
    public async Task<ReleasePublishResult<ReleaseActionResultDto>> ScheduleAsync(
        string humanId, Guid id, ReleaseScheduleRequest? request, CancellationToken cancellationToken = default)
    {
        var resolved = await ResolveAsync(humanId, id, cancellationToken);
        if (resolved.Refusal is { } refusal)
        {
            return refusal;
        }

        var release = resolved.Release!;
        if (request is null)
        {
            return Invalid(BodyRequiredMessage);
        }

        if (request.Confirmed != true)
        {
            return Invalid(ConfirmRequiredMessage);
        }

        if (request.Version is not { } version)
        {
            return Invalid(VersionRequiredMessage);
        }

        if (!TryParseIsoInstant(request.ScenarioTime, out var embargo))
        {
            return Invalid(ScenarioTimeMessage);
        }

        if (WhyCrossPostInvalid(request.CrossPost) is { } crossPostError)
        {
            return Invalid(crossPostError);
        }

        var exerciseId = release.Item.ExerciseId;
        if (embargo < (await TimeAsync(exerciseId, cancellationToken)).ScenarioTime)
        {
            return Invalid(ScenarioTimePastMessage);
        }

        var check = await TrackedCheckAsync(release, ContentTransitions.Schedule, version, cancellationToken);
        if (check.Refusal is { } conflict)
        {
            return conflict;
        }

        // Story 06: a hold persists the embargo time and the cross-post with the approval request; approval applies them.
        var intent = new ReleaseApprovalIntent
        {
            Action = ReleaseApprovalIntent.ActionSchedule,
            ScenarioTime = request.ScenarioTime,
            CrossPost = request.CrossPost is not null,
            CrossPostText = request.CrossPost?.Text,
        };
        if (await HeldAsync(release, humanId, intent, cancellationToken) is { } held)
        {
            return held;
        }

        if (await StillTrackedAsync(check.Item!, version, cancellationToken) is { } lost)
        {
            return lost;
        }

        var options = Options(request.CrossPost, check.Item!.Headline);
        var caller = Caller(humanId);

        // One transaction around the funnel's schedule and the embargo event (relational only: the EF in-memory test
        // provider has none). A refusal returns before the commit, so nothing survives (story 04's create precedent).
        await using var transaction = _dbContext.Database.IsRelational()
            ? await _dbContext.Database.BeginTransactionAsync(cancellationToken)
            : null;

        var result = await _funnel.ScheduleAsync(
            release.Item.Id, request.ScenarioTime!, options, caller, cancellationToken);
        if (result.Outcome != ContentPublishOutcome.Ok || result.Item is not { } scheduled)
        {
            return await FailedAsync(release.Item.Id, result, cancellationToken);
        }

        var time = await TimeAsync(exerciseId, cancellationToken);
        _dbContext.TelemetryEvents.Add(PressTelemetry.ForEmbargoSet(
            new PressEventTarget(exerciseId, release.Item.Id, release.OrgPersonaId), embargo, caller, time));
        await _dbContext.SaveChangesAsync(cancellationToken);
        if (transaction is not null)
        {
            await transaction.CommitAsync(cancellationToken);
        }

        var pairedPost = new ReleasePairedPostStatusDto
        {
            Status = options.PairedPost is null ? ReleasePairedPostStatuses.None : ReleasePairedPostStatuses.Scheduled,
        };
        return await ActionResultAsync(scheduled, pairedPost, cancellationToken);
    }

    /// <summary>
    /// <c>POST /api/press/releases/{id}/unschedule</c>: cancel the embargo (D4-002 sign-off #2). Back to <c>draft</c> through
    /// the funnel; the audit row is staged (<see cref="IPressAuditTrail"/>), approvers are told when approval is on for the org
    /// (<see cref="IApprovalNotifier"/>), and one <c>press_embargo_cancelled</c> is emitted, all in one transaction.
    /// </summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="id">The release id.</param>
    /// <param name="request">The untrusted request.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>200 with the draft and <c>approversNotified</c>, or the refusal.</returns>
    public async Task<ReleasePublishResult<ReleaseActionResultDto>> UnscheduleAsync(
        string humanId, Guid id, ReleaseUnscheduleRequest? request, CancellationToken cancellationToken = default)
    {
        var resolved = await ResolveAsync(humanId, id, cancellationToken);
        if (resolved.Refusal is { } refusal)
        {
            return refusal;
        }

        var release = resolved.Release!;
        if (request is null)
        {
            return Invalid(BodyRequiredMessage);
        }

        if (request.Confirmed != true)
        {
            return Invalid(ConfirmCancelRequiredMessage);
        }

        if (request.Version is not { } version)
        {
            return Invalid(VersionRequiredMessage);
        }

        var check = await TrackedCheckAsync(release, ContentTransitions.Unschedule, version, cancellationToken);
        if (check.Refusal is { } conflict)
        {
            return conflict;
        }

        var exerciseId = release.Item.ExerciseId;

        // Read before the funnel clears it on this same tracked instance.
        var scheduledAt = check.Item!.ScheduledScenarioTime;
        var caller = Caller(humanId);

        await using var transaction = _dbContext.Database.IsRelational()
            ? await _dbContext.Database.BeginTransactionAsync(cancellationToken)
            : null;

        var result = await _funnel.UnscheduleAsync(release.Item.Id, caller, cancellationToken);
        if (result.Outcome != ContentPublishOutcome.Ok || result.Item is not { } draft)
        {
            return await FailedAsync(release.Item.Id, result, cancellationToken);
        }

        var time = await TimeAsync(exerciseId, cancellationToken);

        // A scheduled row always carries its time; if one does not, say so and record the scenario clock, never the
        // creation time, which would misdate the embargo (cold review S-2).
        if (scheduledAt is null)
        {
            LogScheduledWithoutTime(release.Item.Id);
        }

        var embargo = scheduledAt ?? time.ScenarioTime;
        var cancelled = new EmbargoCancelled(
            exerciseId, release.Item.Id, release.OrgPersonaId, humanId, embargo, time.ScenarioTime, time.WallClock);
        await _audit.RecordEmbargoCancelledAsync(cancelled, cancellationToken);
        var notified = await _approvalSettings.IsApprovalRequiredAsync(release.OrgPersonaId, cancellationToken)
            ? await _notifier.NotifyEmbargoCancelledAsync(cancelled, cancellationToken)
            : 0;
        _dbContext.TelemetryEvents.Add(PressTelemetry.ForEmbargoCancelled(
            new PressEventTarget(exerciseId, release.Item.Id, release.OrgPersonaId), embargo, notified, caller, time));
        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException ex) when (PressApprovalJson.IsUniqueViolation(ex))
        {
            // Story 06 re-review S-6: the embargo-cancel audit row lost its trail slot to a concurrent approval write. The
            // transaction rolls back (the release stays scheduled) and the caller gets the 409 with the release as it is now,
            // never a 500.
            if (transaction is not null)
            {
                await transaction.RollbackAsync(cancellationToken);
            }

            _dbContext.ChangeTracker.Clear();
            LogEmbargoCancelRace(release.Item.Id);
            return ReleasePublishResult.Conflict<ReleaseActionResultDto>(
                await _authors.CurrentAuthorViewAsync(release.Item.Id, cancellationToken), [StaleVersionMessage]);
        }

        if (transaction is not null)
        {
            await transaction.CommitAsync(cancellationToken);
        }

        if (await _authors.ToAuthorAsync(draft, cancellationToken) is not { } dto)
        {
            return Unprojected(release.Item.Id, result.Outcome);
        }

        return ReleasePublishResult.Ok(new ReleaseActionResultDto { Release = dto, ApproversNotified = notified });
    }

    /// <summary>
    /// <c>POST /api/press/releases/{id}/revise</c>: a visible <c>update</c> revision of a published release (PRS-005, Q6). The
    /// funnel snapshots the prior content, increments <c>RevisionCount</c>, pushes <c>ContentRevised</c> and emits one
    /// <c>content_revised</c>. <c>correction</c> and <c>silent_rewrite</c> are staff levers: a 400 here.
    /// </summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="id">The release id.</param>
    /// <param name="request">The untrusted request.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>200 with the revised release, or the refusal.</returns>
    public async Task<ReleasePublishResult<ReleaseActionResultDto>> ReviseAsync(
        string humanId, Guid id, ReleaseReviseRequest? request, CancellationToken cancellationToken = default)
    {
        var resolved = await ResolveAsync(humanId, id, cancellationToken);
        if (resolved.Refusal is { } refusal)
        {
            return refusal;
        }

        var release = resolved.Release!;
        if (request is null)
        {
            return Invalid(BodyRequiredMessage);
        }

        if (request.Kind is not null && !string.Equals(request.Kind, ChannelVocabulary.RevisionUpdate, StringComparison.Ordinal))
        {
            return Invalid(ReviseKindMessage);
        }

        if (request.Fields is not { } fields)
        {
            return Invalid(ReviseFieldsRequiredMessage);
        }

        if (ContentTransitions.TargetOf(ContentTransitions.Revise, release.Item.Status) is null)
        {
            return await ConflictAsync(
                release.Item, ContentTransitions.IllegalMessage(ContentTransitions.Revise, release.Item.Status), cancellationToken);
        }

        var prepared = await _authors.PrepareEditAsync(humanId, release, fields, cancellationToken);
        if (prepared.Refusal is { } prepareRefusal)
        {
            var refused = FromPrepareRefusal(prepareRefusal);
            if (refused.Outcome == ReleasePublishOutcome.ServerError)
            {
                LogPrepareFault(release.Item.Id, prepareRefusal.Outcome);
            }

            return refused;
        }

        var options = new ReviseOptions
        {
            Kind = ChannelVocabulary.RevisionUpdate,
            Note = string.IsNullOrWhiteSpace(request.Note) ? null : request.Note,
            Fields = prepared.Write!,
            TouchUpdatedStamp = true,
            AcceptAttachedMedia = true,
        };
        var result = await _funnel.ReviseAsync(release.Item.Id, options, Caller(humanId), cancellationToken);
        if (result.Outcome != ContentPublishOutcome.Ok || result.Item is not { } revised)
        {
            return await FailedAsync(release.Item.Id, result, cancellationToken);
        }

        return await ActionResultAsync(revised, pairedPost: null, cancellationToken);
    }

    /// <summary>
    /// <c>POST /api/press/releases/{id}/crosspost-preview</c>: the exact link card the cross-post would carry, built by F06's
    /// link-card projector, even for an unpublished release; only for humans who may release as its org. Never writes.
    /// </summary>
    /// <param name="humanId">The session's acting human.</param>
    /// <param name="id">The release id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>200 with the card, or the refusal (401 / the one 404).</returns>
    public async Task<ReleasePublishResult<ReleaseCrossPostPreviewDto>> PreviewCrossPostAsync(
        string humanId, Guid id, CancellationToken cancellationToken = default)
    {
        if (Scope() is null || string.IsNullOrWhiteSpace(humanId))
        {
            return ReleasePublishResult.Refused<ReleaseCrossPostPreviewDto>(ReleasePublishOutcome.Unauthorized);
        }

        var release = await _authors.ResolveReleaseAsync(humanId, id, cancellationToken);
        var outlet = release is null
            ? null
            : await _dbContext.Outlets.AsNoTracking().FirstOrDefaultAsync(o => o.Id == release.Item.OutletId, cancellationToken);
        if (release is null || outlet is null)
        {
            return ReleasePublishResult.Refused<ReleaseCrossPostPreviewDto>(ReleasePublishOutcome.NotFound);
        }

        var card = await _linkCards.ToLinkPreviewAsync(release.Item, outlet, cancellationToken);
        var handle = outlet.PairedPersonaId is { } personaId
            ? await _dbContext.Personas.AsNoTracking()
                .Where(p => p.Id == personaId)
                .Select(p => p.Handle)
                .FirstOrDefaultAsync(cancellationToken)
            : null;

        return ReleasePublishResult.Ok(new ReleaseCrossPostPreviewDto
        {
            Title = card.Title,
            Description = card.Description,
            Image = card.Image,
            SourceName = card.SourceName,
            Handle = string.IsNullOrWhiteSpace(handle) ? null : "@" + handle,
            Permalink = card.Permalink,
        });
    }

    /// <summary>
    /// The post text for a cross-post: the request's text, or null so the poster uses the headline verbatim, or, when the
    /// headline is longer than <see cref="MaxCrossPostCodePoints"/>, its first 280 code points (D4-004).
    /// </summary>
    /// <param name="text">The requested text, or null.</param>
    /// <param name="headline">The release's headline.</param>
    /// <returns>The text to pass as <c>pairedPost.text</c>.</returns>
    public static string? CrossPostText(string? text, string headline)
    {
        ArgumentNullException.ThrowIfNull(headline);
        if (!string.IsNullOrWhiteSpace(text))
        {
            return text.Trim();
        }

        return headline.EnumerateRunes().Count() <= MaxCrossPostCodePoints
            ? null
            : string.Concat(headline.EnumerateRunes().Take(MaxCrossPostCodePoints).Select(r => r.ToString())).TrimEnd();
    }

    /// <summary>
    /// Story 06: applies what the author confirmed, once an approver has approved it (D4-007): publish now, or embargo until
    /// <paramref name="embargo"/>, with the cross-post the author asked for, AS THE AUTHOR (participant origin, the
    /// requester's acting human). The release approval gate is not consulted again; the caller passes exactly the approved
    /// intent. The funnel's publish-time approval gate re-checks that the approval stands for this exact content and that the
    /// action fits the approved one (it cannot see this call's cross-post). An embargo time already reached publishes now
    /// (<c>embargoLapsed</c>).
    /// </summary>
    /// <param name="authorHumanId">The human who confirmed (the approval request's requester).</param>
    /// <param name="releaseId">The release.</param>
    /// <param name="version">The version the approver acted on (the release's current version).</param>
    /// <param name="embargo">The embargo time the author confirmed, or null for publish now.</param>
    /// <param name="crossPost">The cross-post the author asked for, or null for none.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The publish or schedule result (the author view), and whether a confirmed embargo had already lapsed.</returns>
    internal async Task<(ReleasePublishResult<ReleaseActionResultDto> Result, bool EmbargoLapsed)> ApplyApprovedAsync(
        string authorHumanId,
        Guid releaseId,
        int version,
        DateTimeOffset? embargo,
        ReleaseCrossPostRequest? crossPost,
        CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(authorHumanId);
        if (Scope() is not { } exerciseId)
        {
            return (ReleasePublishResult.Refused<ReleaseActionResultDto>(ReleasePublishOutcome.Unauthorized), false);
        }

        var item = await TrackedAsync(releaseId, exerciseId, cancellationToken);
        if (item is null || ReleasePayloadReader.TryParseObject(item.PayloadJson) is not { } payload
            || ReleasePayloadReader.Read(payload, fromStore: true, []) is not { } read)
        {
            return (ReleasePublishResult.Refused<ReleaseActionResultDto>(ReleasePublishOutcome.NotFound), false);
        }

        var release = new ResolvedRelease(item, read.OrgPersonaId, ReleaseAuthorService.StateOf(item.Status));
        var caller = Caller(authorHumanId);
        var time = await TimeAsync(exerciseId, cancellationToken);
        var schedule = embargo is { } until && until > time.ScenarioTime;
        var lapsed = embargo is not null && !schedule;

        var check = await TrackedCheckAsync(
            release, schedule ? ContentTransitions.Schedule : ContentTransitions.Publish, version, cancellationToken);
        if (check.Refusal is { } conflict)
        {
            return (conflict, lapsed);
        }

        var options = Options(crossPost, check.Item!.Headline);
        if (!schedule)
        {
            var published = await _funnel.PublishAsync(releaseId, options, caller, cancellationToken);
            return published.Outcome != ContentPublishOutcome.Ok || published.Item is not { } done
                ? (await FailedAsync(releaseId, published, cancellationToken), lapsed)
                : (await ActionResultAsync(done, PairedPostStatus(options, published.SideEffectWarnings), cancellationToken), lapsed);
        }

        // As the schedule verb: one transaction around the funnel's schedule and the embargo event (relational only).
        await using var transaction = _dbContext.Database.IsRelational()
            ? await _dbContext.Database.BeginTransactionAsync(cancellationToken)
            : null;
        var scenarioTime = embargo!.Value.ToString("o", CultureInfo.InvariantCulture);
        var result = await _funnel.ScheduleAsync(releaseId, scenarioTime, options, caller, cancellationToken);
        if (result.Outcome != ContentPublishOutcome.Ok || result.Item is not { } scheduled)
        {
            return (await FailedAsync(releaseId, result, cancellationToken), false);
        }

        _dbContext.TelemetryEvents.Add(PressTelemetry.ForEmbargoSet(
            new PressEventTarget(exerciseId, releaseId, release.OrgPersonaId), embargo.Value, caller, time));
        await _dbContext.SaveChangesAsync(cancellationToken);
        if (transaction is not null)
        {
            await transaction.CommitAsync(cancellationToken);
        }

        var pairedPost = new ReleasePairedPostStatusDto
        {
            Status = options.PairedPost is null ? ReleasePairedPostStatuses.None : ReleasePairedPostStatuses.Scheduled,
        };
        return (await ActionResultAsync(scheduled, pairedPost, cancellationToken), false);
    }

    private static ContentCaller Caller(string humanId) =>
        new() { Origin = ChannelVocabulary.OriginParticipant, ActingHumanId = humanId };

    /// <summary>Always explicit options: the paired post only when the request asks for it (absent = no post).</summary>
    private static PublishOptions Options(ReleaseCrossPostRequest? crossPost, string headline) => new()
    {
        PairedPost = crossPost is null ? null : new PairedPostOptions { Text = CrossPostText(crossPost.Text, headline) },
    };

    private static string? WhyCrossPostInvalid(ReleaseCrossPostRequest? crossPost) =>
        crossPost?.Text is { } text && text.Trim().EnumerateRunes().Count() > MaxCrossPostCodePoints
            ? CrossPostTextTooLongMessage
            : null;

    /// <summary>The cross-post status of a committed publish, read from the funnel's side-effect warnings.</summary>
    private static ReleasePairedPostStatusDto PairedPostStatus(PublishOptions options, IReadOnlyList<string>? warnings)
    {
        if (options.PairedPost is null)
        {
            return new ReleasePairedPostStatusDto { Status = ReleasePairedPostStatuses.None };
        }

        var all = warnings ?? [];
        if (all.Contains(ContentPublishService.PairedPostFailedMessage, StringComparer.Ordinal))
        {
            return new ReleasePairedPostStatusDto
            {
                Status = ReleasePairedPostStatuses.Failed, Message = ContentPublishService.PairedPostFailedMessage,
            };
        }

        var skipped = all.FirstOrDefault(w => w is ContentPublishService.NoPairedPosterMessage or ContentPublishService.NoPairedPersonaMessage);
        return skipped is not null
            ? new ReleasePairedPostStatusDto { Status = ReleasePairedPostStatuses.Skipped, Message = skipped }
            : new ReleasePairedPostStatusDto { Status = ReleasePairedPostStatuses.Posted };
    }

    private static ReleasePublishResult<ReleaseActionResultDto> Invalid(params string[] errors) =>
        ReleasePublishResult.Refused<ReleaseActionResultDto>(ReleasePublishOutcome.Invalid, errors);

    /// <summary>
    /// A strict ISO-8601 instant with an explicit offset or <c>Z</c> (the funnel's own rule): a bare time or a locale date is
    /// refused, never read as "today".
    /// </summary>
    private static bool TryParseIsoInstant(string? value, out DateTimeOffset instant)
    {
        instant = default;
        return value is not null
            && IsoInstant().IsMatch(value)
            && DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out instant);
    }

    private Guid? Scope() => _exerciseContext.CurrentExerciseId is { } scope && scope != Guid.Empty ? scope : null;

    /// <summary>401 / the one 404, or the release the human may act on.</summary>
    private async Task<(ResolvedRelease? Release, ReleasePublishResult<ReleaseActionResultDto>? Refusal)> ResolveAsync(
        string humanId, Guid id, CancellationToken cancellationToken)
    {
        if (Scope() is null || string.IsNullOrWhiteSpace(humanId))
        {
            return (null, ReleasePublishResult.Refused<ReleaseActionResultDto>(ReleasePublishOutcome.Unauthorized));
        }

        var release = await _authors.ResolveReleaseAsync(humanId, id, cancellationToken);
        return release is null
            ? (null, ReleasePublishResult.Refused<ReleaseActionResultDto>(ReleasePublishOutcome.NotFound))
            : (release, null);
    }

    /// <summary>
    /// Loads the release TRACKED on the scoped context the funnel shares, then answers 409 for an illegal transition (FC-1)
    /// and for a stale version, both with the release as it is now (Gate-1 W-1).
    /// </summary>
    /// <remarks>
    /// The funnel's own load (<c>LoadForActionAsync</c>) is a tracked query on the same context, so EF identity resolution
    /// hands it THIS instance, with the values (and the <c>Version</c> concurrency token) read here, never re-read. A save
    /// by anyone else that commits after this check (an org-mate's autosave during the approval gate) therefore fails the
    /// funnel's <c>SaveChanges</c> on the token, which the funnel answers as a conflict: the version the human confirmed is
    /// the only version that can go out.
    /// </remarks>
    private async Task<(ContentItem? Item, ReleasePublishResult<ReleaseActionResultDto>? Refusal)> TrackedCheckAsync(
        ResolvedRelease release, string action, int version, CancellationToken cancellationToken)
    {
        var item = await TrackedAsync(release.Item.Id, release.Item.ExerciseId, cancellationToken);
        if (item is null)
        {
            return (null, ReleasePublishResult.Refused<ReleaseActionResultDto>(ReleasePublishOutcome.NotFound));
        }

        if (ContentTransitions.TargetOf(action, item.Status) is null)
        {
            return (null, await ConflictAsync(item, ContentTransitions.IllegalMessage(action, item.Status), cancellationToken));
        }

        return version != item.Version
            ? (null, await ConflictAsync(item, StaleVersionMessage, cancellationToken))
            : (item, null);
    }

    /// <summary>
    /// After the approval gate: the checked instance must still be the tracked one (a gate that cleared the change tracker
    /// would let the funnel re-read the row). If it was detached, the row is re-loaded tracked and re-checked; null when the
    /// funnel will act on a checked instance.
    /// </summary>
    private async Task<ReleasePublishResult<ReleaseActionResultDto>?> StillTrackedAsync(
        ContentItem checkedItem, int version, CancellationToken cancellationToken)
    {
        if (_dbContext.Entry(checkedItem).State != EntityState.Detached)
        {
            return null;
        }

        var item = await TrackedAsync(checkedItem.Id, checkedItem.ExerciseId, cancellationToken);
        if (item is null)
        {
            return ReleasePublishResult.Refused<ReleaseActionResultDto>(ReleasePublishOutcome.NotFound);
        }

        return item.Version != version ? await ConflictAsync(item, StaleVersionMessage, cancellationToken) : null;
    }

    /// <summary>The release row, TRACKED (the explicit exercise predicate restates the central filter).</summary>
    private Task<ContentItem?> TrackedAsync(Guid id, Guid exerciseId, CancellationToken cancellationToken) =>
        _dbContext.ContentItems.FirstOrDefaultAsync(
            candidate => candidate.Id == id && candidate.ExerciseId == exerciseId && candidate.Kind == ChannelVocabulary.KindRelease,
            cancellationToken);

    private async Task<ReleasePublishResult<ReleaseActionResultDto>> ConflictAsync(
        ContentItem item, string message, CancellationToken cancellationToken)
    {
        var current = await _authors.ToAuthorAsync(await _projector.ToStaffAsync(item, cancellationToken), cancellationToken);
        return ReleasePublishResult.Conflict<ReleaseActionResultDto>(current, [message]);
    }

    /// <summary>The approval gate (PC-4): null on <c>Pass</c>, else the 202 naming the approval the release waits on.</summary>
    private async Task<ReleasePublishResult<ReleaseActionResultDto>?> HeldAsync(
        ResolvedRelease release, string humanId, ReleaseApprovalIntent intent, CancellationToken cancellationToken)
    {
        var decision = await _gate.EvaluateAsync(release.Item, humanId, intent, cancellationToken);

        // Fail closed (Gate-1 S-2): a gate that answers no decision, or a hold that names no approval, is a fault, never a
        // pass. Nothing has changed yet; the caller gets a detail-free 500.
        if (decision is null || (decision.IsHeld && decision.ApprovalId is null))
        {
            LogGateFault(release.Item.Id);
            return ReleasePublishResult.Refused<ReleaseActionResultDto>(ReleasePublishOutcome.Failed);
        }

        if (!decision.IsHeld)
        {
            return null;
        }

        // Story 06's gate records the approval; re-read the release so the answer shows what it left behind.
        var item = await _dbContext.ContentItems.AsNoTracking()
            .FirstOrDefaultAsync(candidate => candidate.Id == release.Item.Id, cancellationToken) ?? release.Item;
        var dto = await _authors.ToAuthorAsync(await _projector.ToStaffAsync(item, cancellationToken), cancellationToken);
        return dto is null
            ? Unprojected(release.Item.Id, ContentPublishOutcome.Held)
            : ReleasePublishResult.Held(new ReleaseActionResultDto { Release = dto, ApprovalId = decision.ApprovalId.ToString() });
    }

    private async Task<ReleasePublishResult<ReleaseActionResultDto>> ActionResultAsync(
        ChannelContentStaffDto item, ReleasePairedPostStatusDto? pairedPost, CancellationToken cancellationToken) =>
        await _authors.ToAuthorAsync(item, cancellationToken) is { } dto
            ? ReleasePublishResult.Ok(new ReleaseActionResultDto { Release = dto, PairedPost = pairedPost })
            : Unprojected(Guid.Parse(item.Id), ContentPublishOutcome.Ok);

    /// <summary>A funnel refusal as the publish result (a 409 carries the release as it is now, as the author sees it).</summary>
    private async Task<ReleasePublishResult<ReleaseActionResultDto>> FailedAsync(
        Guid releaseId, ContentPublishResult result, CancellationToken cancellationToken)
    {
        // Story 06 (open item S-1): a funnel-level hold of a release that is now PENDING approval (a racing confirm requested
        // it after this one's gate passed) is the same 202 as the release gate's, naming that approval. Any other hold is a
        // 409 with the release as it is now.
        if (result.Outcome == ContentPublishOutcome.Held
            && (await _approvalStates.ReadAsync([releaseId], cancellationToken)).GetValueOrDefault(releaseId) is
                { Phase: ReleaseApprovalPhase.Pending, ApprovalId: { } pending }
            && await _authors.CurrentAuthorViewAsync(releaseId, cancellationToken) is { } waiting)
        {
            return ReleasePublishResult.Held(new ReleaseActionResultDto { Release = waiting, ApprovalId = pending.ToString() });
        }

        switch (result.Outcome)
        {
            case ContentPublishOutcome.Conflict:
            case ContentPublishOutcome.Held:
                // The row as it is now, never the (possibly older) tracked instance the funnel acted on (re-review S-1).
                // Story 06 (Gate-1 S-7): the pending-approval hold reason names the staff bypass; a participant reads the
                // participant-safe form.
                var current = await _authors.CurrentAuthorViewAsync(releaseId, cancellationToken);
                return ReleasePublishResult.Conflict<ReleaseActionResultDto>(
                    current, [.. result.Errors.Select(ReleaseApprovalPublishGate.ParticipantSafe)]);
            case ContentPublishOutcome.Invalid:
                return Invalid([.. result.Errors]);
            case ContentPublishOutcome.NotFound:
                return ReleasePublishResult.Refused<ReleaseActionResultDto>(ReleasePublishOutcome.NotFound);
            default:
                // An Ok without an item (committed, unshown) or an outcome this service does not know.
                return Unprojected(releaseId, result.Outcome);
        }
    }

    /// <summary>
    /// The change may have committed but cannot be shown: logged with the release id, and answered as a detail-free 500
    /// (Gate-1 W-2). Never a 404, which would tell the client a release it just changed is gone; never a bare 200.
    /// </summary>
    private ReleasePublishResult<ReleaseActionResultDto> Unprojected(Guid releaseId, ContentPublishOutcome outcome)
    {
        LogUnprojected(releaseId, outcome);
        return ReleasePublishResult.Refused<ReleaseActionResultDto>(ReleasePublishOutcome.ServerError);
    }

    /// <summary>
    /// A refusal from <see cref="ReleaseAuthorService.PrepareEditAsync"/> as the revise result, outcome by outcome (Gate-1
    /// W-2): 400 with its errors, 409 with the release as it is, the one 404, 401, and a detail-free 500 for a server error
    /// or any outcome a preparation should never answer.
    /// </summary>
    /// <param name="refusal">The preparation's refusal.</param>
    /// <returns>The revise result.</returns>
    internal static ReleasePublishResult<ReleaseActionResultDto> FromPrepareRefusal(ReleaseAuthorResult<ReleaseAuthorDto> refusal)
    {
        ArgumentNullException.ThrowIfNull(refusal);
        return refusal.Outcome switch
        {
            ReleaseAuthorOutcome.Invalid => ReleasePublishResult.Refused<ReleaseActionResultDto>(
                ReleasePublishOutcome.Invalid, [.. refusal.Errors]),
            ReleaseAuthorOutcome.Conflict => ReleasePublishResult.Conflict<ReleaseActionResultDto>(refusal.Current, refusal.Errors),
            ReleaseAuthorOutcome.NotFound => ReleasePublishResult.Refused<ReleaseActionResultDto>(ReleasePublishOutcome.NotFound),
            ReleaseAuthorOutcome.Unauthorized => ReleasePublishResult.Refused<ReleaseActionResultDto>(ReleasePublishOutcome.Unauthorized),
            _ => ReleasePublishResult.Refused<ReleaseActionResultDto>(ReleasePublishOutcome.ServerError),
        };
    }

    /// <summary>The one clock read for an event: native clock, then the stored instant, then the wall clock (COR-053).</summary>
    private async Task<ContentEventTime> TimeAsync(Guid exerciseId, CancellationToken cancellationToken)
    {
        var facts = await _exerciseFacts.GetAsync(exerciseId, cancellationToken);
        var now = _time.GetUtcNow();
        var scenario = _clock.CurrentScenarioTime(exerciseId) ?? facts?.StoredScenarioTime ?? now;
        var timeZone = facts?.TimeZone is { } zone && !string.IsNullOrWhiteSpace(zone) ? zone : FallbackTimeZone;
        return new ContentEventTime(now, scenario, timeZone);
    }

    [GeneratedRegex(
        @"\A[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,7})?)?(Z|[+-][0-9]{2}:[0-9]{2})\z",
        RegexOptions.CultureInvariant)]
    private static partial Regex IsoInstant();

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Error,
        Message = "A press release action on release {ReleaseId} ended {Outcome} without a projected item; answered 500.")]
    private partial void LogUnprojected(Guid releaseId, ContentPublishOutcome outcome);

    [LoggerMessage(
        EventId = 3,
        Level = LogLevel.Error,
        Message = "Preparing the revise of release {ReleaseId} ended {Outcome}; nothing was changed, answered 500.")]
    private partial void LogPrepareFault(Guid releaseId, ReleaseAuthorOutcome outcome);

    [LoggerMessage(
        EventId = 4,
        Level = LogLevel.Warning,
        Message = "Scheduled release {ReleaseId} had no scheduled scenario time; the embargo cancel records the scenario clock.")]
    private partial void LogScheduledWithoutTime(Guid releaseId);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Error,
        Message = "The release approval gate answered no usable decision for release {ReleaseId}; nothing was changed.")]
    private partial void LogGateFault(Guid releaseId);

    [LoggerMessage(
        EventId = 5,
        Level = LogLevel.Warning,
        Message = "The embargo cancel of release {ReleaseId} lost its audit slot to a concurrent approval write; rolled back, answered 409.")]
    private partial void LogEmbargoCancelRace(Guid releaseId);
}

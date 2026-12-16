namespace Pulse.WebApi.Features.Weather.Timeline;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Read;

/// <summary>
/// The issue-update helper (weather-source story 05, #756; WX-012): <c>POST /api/weather/products/{id}/issue-update</c> turns a
/// published product into a pre-filled follow-up DRAFT (<see cref="WeatherFollowUpDraft"/>) created through the one funnel,
/// <see cref="IContentPublishService.CreateDraftAsync"/>. It NEVER publishes, schedules or edits anything. Scoped.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation and identity (XC-001, COR-018).</b> The exercise comes only from <see cref="IExerciseContext"/>; the original
/// is read through the central filter with the exercise predicate restated, so an unknown, soft-deleted, other-exercise or
/// non-product id is the same <c>404</c>. The draft is made as <c>{ origin: controller, actingHumanId: the staff user }</c>
/// from the staff session, never from the request. No scope or no staff session = <c>401</c> (fail closed).
/// </para>
/// <para>
/// <b>Invalid transitions are <c>409</c></b>: the original is not <c>published</c> (a draft, scheduled or retracted item), its
/// stored payload does not read, it is itself a <c>cancel</c> notice, it was published after scenario now (a backward jump),
/// it is <c>cancelled</c> or <c>expired</c> at scenario now (story 03's state rule through
/// <see cref="WeatherTimelineCandidates"/>, so the helper and the site agree), an update or upgrade has already replaced it
/// (follow up the current product, so a chain never splits), or the action is <c>upgrade</c> on a warning.
/// </para>
/// <para>
/// <b>Validation is the funnel's.</b> The draft goes through the kind's <c>ValidatePayloadAsync</c> like any other write; a
/// refusal there is the funnel's <c>400</c>. A warning DRAFT may lack its IBW block (Tom's decision, Gate 1 M-1), so an
/// upgrade of a watch with no IBW is a draft to fill in; the IBW is required when it is scheduled or published.
/// <b>Telemetry</b> is the funnel's too: the helper adds no event of its own.
/// </para>
/// </remarks>
public sealed class WeatherIssueUpdateService
{
    /// <summary>The 400 for a missing or unknown action.</summary>
    public const string ActionMessage = "action must be one of update, upgrade, cancel.";

    /// <summary>The 409 for a product that is not published (draft or scheduled).</summary>
    public const string NotPublishedMessage = "Only a published product can be followed up.";

    /// <summary>The 409 for a retracted product.</summary>
    public const string RetractedMessage = "This product has been retracted; nothing can follow it.";

    /// <summary>The 409 for a stored payload that does not read.</summary>
    public const string UnreadableMessage = "This product's stored data cannot be read, so no follow-up can be drafted from it.";

    /// <summary>The 409 for a cancel notice.</summary>
    public const string CancelNoticeMessage = "This is a cancellation; nothing follows it.";

    /// <summary>The 409 for a cancelled product.</summary>
    public const string CancelledMessage = "This product has been cancelled.";

    /// <summary>The 409 for an expired product.</summary>
    public const string ExpiredMessage = "This product has expired. Issue a new product instead.";

    /// <summary>The 409 for an upgrade of a warning.</summary>
    public const string UpgradeWarningMessage = "A warning cannot be upgraded.";

    /// <summary>The 409 for a product an update or upgrade has already replaced (Gate 1 H-1): follow the current one up.</summary>
    public const string ReplacedMessage = "This product has been replaced. Follow up the current product instead.";

    /// <summary>The 409 for a product published after scenario now (a backward jump, Gate 1 M-2).</summary>
    public const string AheadOfClockMessage =
        "This product is ahead of the scenario clock; it can't be followed up until the clock reaches it.";

    private readonly PulseDbContext _db;
    private readonly IExerciseContext _exerciseContext;
    private readonly ICurrentStaffSessionAccessor _staffSession;
    private readonly IContentPublishService _funnel;
    private readonly IReadOnlyList<IContentKindDescriptor> _descriptors;
    private readonly IExerciseClock _clock;
    private readonly ExerciseFactsReader _exerciseFacts;
    private readonly ILogger<WeatherIssueUpdateService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="db">The scoped context (reads only; the draft is written by the funnel).</param>
    /// <param name="exerciseContext">The request's resolved exercise (the only scope source).</param>
    /// <param name="staffSession">The staff session: the only source of the acting human.</param>
    /// <param name="funnel">The publish funnel (FC-7).</param>
    /// <param name="descriptors">The registered content kinds (the shared projection the state rule reads).</param>
    /// <param name="clock">The native per-exercise scenario clock.</param>
    /// <param name="exerciseFacts">The exercise-row read (the stored scenario instant fallback).</param>
    /// <param name="logger">Where a throwing payload projection is reported.</param>
    public WeatherIssueUpdateService(
        PulseDbContext db,
        IExerciseContext exerciseContext,
        ICurrentStaffSessionAccessor staffSession,
        IContentPublishService funnel,
        IEnumerable<IContentKindDescriptor> descriptors,
        IExerciseClock clock,
        ExerciseFactsReader exerciseFacts,
        ILogger<WeatherIssueUpdateService> logger)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(staffSession);
        ArgumentNullException.ThrowIfNull(funnel);
        ArgumentNullException.ThrowIfNull(descriptors);
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(exerciseFacts);
        ArgumentNullException.ThrowIfNull(logger);
        _db = db;
        _exerciseContext = exerciseContext;
        _staffSession = staffSession;
        _funnel = funnel;
        _descriptors = descriptors.ToList();
        _clock = clock;
        _exerciseFacts = exerciseFacts;
        _logger = logger;
    }

    /// <summary><c>POST /api/weather/products/{id}/issue-update</c>: creates the follow-up draft and returns its staff view.</summary>
    /// <param name="id">The published product's id.</param>
    /// <param name="request">The action.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The draft (200), or a 400 / 404 / 409 refusal, or the fail-closed 401.</returns>
    public async Task<WeatherTimelineResult<ChannelContentStaffDto>> IssueUpdateAsync(
        Guid id, WeatherIssueUpdateRequest? request, CancellationToken cancellationToken = default)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return WeatherTimelineResult.Unauthorized<ChannelContentStaffDto>();
        }

        var staff = await _staffSession.GetCurrentStaffSessionAsync(cancellationToken);
        if (staff is null)
        {
            return WeatherTimelineResult.Unauthorized<ChannelContentStaffDto>();
        }

        var action = request?.Action;
        if (action is not (WeatherVocabulary.ActionUpdate or WeatherVocabulary.ActionUpgrade or WeatherVocabulary.ActionCancel))
        {
            return WeatherTimelineResult.Invalid<ChannelContentStaffDto>(ActionMessage);
        }

        // The central filter scopes this read (and hides soft-deleted rows); the explicit predicate restates the exercise.
        var loaded = await (
                from item in _db.ContentItems.AsNoTracking()
                join outlet in _db.Outlets.AsNoTracking() on item.OutletId equals outlet.Id
                where item.Id == id
                    && item.ExerciseId == exerciseId
                    && item.ChannelId == ChannelVocabulary.Weather
                    && item.Kind == ChannelVocabulary.KindWeatherProduct
                select new
                {
                    item,
                    OutletSlug = outlet.Slug,
                    OutletEnabled = outlet.Enabled && outlet.ChannelId == ChannelVocabulary.Weather,
                })
            .FirstOrDefaultAsync(cancellationToken);
        if (loaded is null)
        {
            return WeatherTimelineResult.NotFound<ChannelContentStaffDto>();
        }

        var original = loaded.item;
        if (original.Status != ChannelVocabulary.StatusPublished || original.PublishedScenarioTime is null)
        {
            return WeatherTimelineResult.Conflict<ChannelContentStaffDto>(
                original.Status == ChannelVocabulary.StatusRetracted ? RetractedMessage : NotPublishedMessage);
        }

        var product = WeatherKindSupport.TryParseObject(original.PayloadJson) is { } stored
            ? WeatherPayloadReader.ReadProduct(stored, fromStore: true, [])
            : null;
        var row = ToRow(original, loaded.OutletSlug, loaded.OutletEnabled);
        var candidate = WeatherSiteResolver.ReadProduct(WeatherTimelineCandidates.Source(row, _descriptors, _logger));
        if (product is null || candidate is null)
        {
            return WeatherTimelineResult.Conflict<ChannelContentStaffDto>(UnreadableMessage);
        }

        if (product.Action == WeatherVocabulary.ActionCancel)
        {
            return WeatherTimelineResult.Conflict<ChannelContentStaffDto>(CancelNoticeMessage);
        }

        var now = _clock.CurrentScenarioTime(exerciseId)
            ?? (await _exerciseFacts.GetAsync(exerciseId, cancellationToken))?.StoredScenarioTime;
        if (now is { } scenarioNow && original.PublishedScenarioTime > scenarioNow)
        {
            return WeatherTimelineResult.Conflict<ChannelContentStaffDto>(AheadOfClockMessage);
        }

        var superseders = await SupersedersAsync(exerciseId, candidate, now, cancellationToken);
        var resolution = WeatherTimelineCandidates.Resolve(
            [(candidate, WeatherTimelineCandidates.CanSupersede(row, now))], superseders, now)[0];
        var state = resolution.State;
        if (state == WeatherVocabulary.StateCancelled)
        {
            return WeatherTimelineResult.Conflict<ChannelContentStaffDto>(CancelledMessage);
        }

        if (state == WeatherVocabulary.StateExpired)
        {
            return WeatherTimelineResult.Conflict<ChannelContentStaffDto>(ExpiredMessage);
        }

        if (resolution.SupersededBy is not null)
        {
            return WeatherTimelineResult.Conflict<ChannelContentStaffDto>(ReplacedMessage);
        }

        if (action == WeatherVocabulary.ActionUpgrade && product.ProductType == WeatherVocabulary.ProductWarning)
        {
            return WeatherTimelineResult.Conflict<ChannelContentStaffDto>(UpgradeWarningMessage);
        }

        var draft = WeatherFollowUpDraft.Build(original, product, action, now);
        var caller = new ContentCaller { Origin = ChannelVocabulary.OriginController, ActingHumanId = staff.StaffUserId.ToString() };
        var result = await _funnel.CreateDraftAsync(draft, caller, cancellationToken);
        return result.Outcome switch
        {
            ContentPublishOutcome.Ok when result.Item is { } created => WeatherTimelineResult.Ok(created),
            ContentPublishOutcome.Invalid => WeatherTimelineResult.Invalid<ChannelContentStaffDto>([.. result.Errors]),
            ContentPublishOutcome.NotFound => WeatherTimelineResult.NotFound<ChannelContentStaffDto>(),
            _ => WeatherTimelineResult.Conflict<ChannelContentStaffDto>(string.Join(" ", result.Errors)),
        };
    }

    /// <summary>
    /// Every published product that names the original's permalink (story 03's superseder source, the same SQL safe superset
    /// and exact in-memory rule), in an enabled weather outlet (the outlets the site reads, Gate 1 M-3), at or before scenario
    /// now when known, and not the original itself. ONE query, bounded by the products that name this one permalink.
    /// </summary>
    private async Task<IReadOnlyList<WeatherProductCandidate>> SupersedersAsync(
        Guid exerciseId, WeatherProductCandidate original, DateTimeOffset? now, CancellationToken cancellationToken)
    {
        var permalinks = new HashSet<string>([original.Source.Permalink], StringComparer.Ordinal);
        var query =
            from item in WeatherCandidateQueries.SupersederSource(_db, permalinks).AsNoTracking()
            join outlet in _db.Outlets.AsNoTracking() on item.OutletId equals outlet.Id
            where item.ExerciseId == exerciseId
                && item.Id != original.Source.Item.Id
                && item.ChannelId == ChannelVocabulary.Weather
                && item.Kind == ChannelVocabulary.KindWeatherProduct
                && item.Status == ChannelVocabulary.StatusPublished
                && item.PublishedScenarioTime != null
                && outlet.Enabled
                && outlet.ChannelId == ChannelVocabulary.Weather
            select new { item, OutletSlug = outlet.Slug };
        if (now is { } at)
        {
            query = query.Where(pair => pair.item.PublishedScenarioTime <= at);
        }

        var rows = await query.ToListAsync(cancellationToken);
        return [.. rows
            .Where(pair => WeatherCandidateQueries.IsSupersederOf(pair.item.PayloadJson, permalinks))
            .Select(pair => WeatherSiteResolver.ReadProduct(
                WeatherTimelineCandidates.Source(ToRow(pair.item, pair.OutletSlug, outletEnabled: true), _descriptors, _logger)))
            .OfType<WeatherProductCandidate>()];
    }

    private static WeatherTimelineRow ToRow(Data.Entities.ContentItem item, string outletSlug, bool outletEnabled) => new(
        item.Id,
        item.ChannelId,
        item.Kind,
        item.OutletId,
        outletSlug,
        item.Slug,
        item.Status,
        item.Headline,
        item.PayloadJson,
        item.ScheduledScenarioTime,
        item.PublishedScenarioTime,
        item.CreatedScenarioTime,
        item.Origin,
        item.InjectId,
        item.LastError,
        outletEnabled);
}

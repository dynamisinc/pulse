namespace Pulse.WebApi.Features.Portal.Seed;

using System.Globalization;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Portal.Contracts;

/// <summary>
/// Seeds the evergreen starter pack (exercise-portal story 21, PRT-030/031) into the request's exercise: one staff
/// action that files <see cref="FillerPack.Current"/> as ordinary <c>news</c> articles, so a portal is not blank on day
/// one. Scoped, like the <see cref="PulseDbContext"/> and the funnel it calls.
/// </summary>
/// <remarks>
/// <para>
/// <b>Only through the funnel (FC-7).</b> Every article is created, published and scheduled by
/// <see cref="IContentPublishService"/>, never as a direct row, so sanitization (the <c>article-rich</c> profile,
/// NFR-004), scenario-time stamping, revisions, the broadcast and the per-transition telemetry
/// (<c>content_published</c> / <c>content_scheduled</c>, with the staff human as actor) are the funnel's, unchanged. Each
/// article is <c>origin: controller</c>, attributed to the calling staff human, <c>background: true</c>, with
/// <c>ExternalSource = pulse-filler-v1</c> and the pack item's stable <c>ExternalRef</c>.
/// </para>
/// <para>
/// <b>Idempotent, and never a resurrection.</b> A pack ref already claimed in this exercise (including by a retracted or
/// soft-deleted item: F01's unique index covers both) is skipped and never touched, so a second call is
/// <c>created: 0, skipped: N</c> and a controller's edits survive. <b>Two calls at once</b> (two planners, or a user who
/// left Portal setup and came back mid-request) never duplicate an article and never fail: the unique index lets one
/// create each ref, and the loser's refused create (the funnel answers it as a result, never an exception) is a skip.
/// </para>
/// <para>
/// <b>Spread (scenario time only, COR-053).</b> The first <see cref="PublishNowCount"/> pack items publish now, so a
/// Staged portal has a lead and a few stories under it; the pack's first item is published last so, on a running clock, it
/// is the newest (on a paused clock the four tie; all are calm). The
/// rest are scheduled one per <see cref="ScheduleInterval"/> of scenario time after the exercise's scenario "now" (item 5
/// at +1 h, item 6 at +2 h, ...), a steady trickle of everyday news through a typical session's lulls rather than a
/// block. Scenario "now" is the funnel's own reading: the live exercise clock, else the stored scenario instant, else the
/// instant an unstarted clock will start at (<see cref="ColdClockStart.ResolveInstant"/>), so a seed in Staged counts from
/// the scenario epoch the clock will use. Staff can unschedule or move any of them like other scheduled content.
/// </para>
/// <para>
/// <b>Isolation (XC-001).</b> The exercise comes only from <see cref="IExerciseContext"/>; the outlet, the claimed refs
/// and the city name are all read through the central exercise filter, and the funnel restates the scope on every call.
/// </para>
/// </remarks>
public sealed partial class FillerSeedService
{
    /// <summary>How many pack items publish at once (the first ones in pack order).</summary>
    public const int PublishNowCount = 4;

    /// <summary>The 409 detail when no news outlet exists to file the articles under.</summary>
    public const string NoNewsOutletMessage =
        "This exercise has no news outlet to file starter stories under. Add a news outlet (for example with Add default outlets), then try again.";

    /// <summary>The 500 detail when the funnel refused a pack article.</summary>
    public const string FailedMessage =
        "Some starter stories could not be added. Stories already added are kept; try again to add the rest.";

    /// <summary>How many times one funnel step is tried when it loses a database race that is not a concurrent seed's claim.</summary>
    public const int MaxAttempts = 3;

    /// <summary>The scenario-time gap between consecutive scheduled pack items.</summary>
    public static readonly TimeSpan ScheduleInterval = TimeSpan.FromHours(1);

    /// <summary>
    /// An explicitly empty option set: "no paired post, no alert" (FC-7a). Passed on publish and persisted on schedule, so a
    /// starter story never cross-posts to Social or raises an alert, whatever a kind default or the runner would resolve.
    /// </summary>
    private static readonly PublishOptions NoSideEffects = new();

    private readonly PulseDbContext _db;
    private readonly IExerciseContext _exerciseContext;
    private readonly IContentPublishService _funnel;
    private readonly ExerciseFactsReader _exerciseFacts;
    private readonly IExerciseClock? _clock;
    private readonly TimeProvider _time;
    private readonly ILogger<FillerSeedService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="db">The scoped unit of work (reads only; every write goes through the funnel).</param>
    /// <param name="exerciseContext">The server-resolved exercise scope (the sole scoping source).</param>
    /// <param name="funnel">The one publish funnel (F04).</param>
    /// <param name="exerciseFacts">The exercise's stored scenario instant.</param>
    /// <param name="clock">The native exercise clock (COR-053); optional, as in the funnel.</param>
    /// <param name="timeProvider">The wall clock, only for the cold-clock start rule; <see cref="TimeProvider.System"/> when absent.</param>
    /// <param name="logger">The staff-command audit log line.</param>
    public FillerSeedService(
        PulseDbContext db,
        IExerciseContext exerciseContext,
        IContentPublishService funnel,
        ExerciseFactsReader exerciseFacts,
        IExerciseClock? clock = null,
        TimeProvider? timeProvider = null,
        ILogger<FillerSeedService>? logger = null)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(funnel);
        ArgumentNullException.ThrowIfNull(exerciseFacts);

        _db = db;
        _exerciseContext = exerciseContext;
        _funnel = funnel;
        _exerciseFacts = exerciseFacts;
        _clock = clock;
        _time = timeProvider ?? TimeProvider.System;
        _logger = logger ?? NullLogger<FillerSeedService>.Instance;
    }

    /// <summary>Seeds the starter pack into the request's exercise.</summary>
    /// <param name="caller">The staff human, from the server-side session (never a request body).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome and, on success, the counts.</returns>
    public async Task<FillerSeedResult> SeedAsync(PortalStaffCaller caller, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(caller);

        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty
            || string.IsNullOrWhiteSpace(caller.ActingHumanId))
        {
            return new FillerSeedResult { Outcome = FillerSeedOutcome.Unauthorized };
        }

        if (await NewsOutletAsync(cancellationToken) is not { } outletId)
        {
            return new FillerSeedResult { Outcome = FillerSeedOutcome.NoNewsOutlet, Detail = NoNewsOutletMessage };
        }

        var pack = FillerPack.Current;
        var claimed = await ClaimedRefsAsync(pack.ExternalSource, cancellationToken);
        var cityName = await _db.PortalConfigs.AsNoTracking().Select(config => config.CityName).FirstOrDefaultAsync(cancellationToken);
        var scenarioNow = await ScenarioNowAsync(exerciseId, cancellationToken);
        var content = new ContentCaller { Origin = ChannelVocabulary.OriginController, ActingHumanId = caller.ActingHumanId };

        var skipped = 0;
        var toPublish = new List<Guid>();
        var scheduled = 0;
        for (var index = 0; index < pack.Items.Count; index++)
        {
            var item = pack.Items[index];
            if (claimed.Contains(item.Ref))
            {
                skipped++;
                continue;
            }

            var (created, lostToConcurrentSeed) = await CreateAsync(pack, item, outletId, cityName, content, cancellationToken);
            if (lostToConcurrentSeed)
            {
                skipped++;
                continue;
            }

            if (created.Outcome != ContentPublishOutcome.Ok || created.Item is null)
            {
                return Failed(exerciseId, item.Ref, "create", created);
            }

            var id = Guid.Parse(created.Item.Id);
            if (index < PublishNowCount)
            {
                toPublish.Add(id);
                continue;
            }

            var due = scenarioNow + (ScheduleInterval * (index - PublishNowCount + 1));
            var schedule = await RetryLostRaceAsync(() => _funnel.ScheduleAsync(
                id, due.ToString("O", CultureInfo.InvariantCulture), NoSideEffects, content, cancellationToken));
            if (schedule.Outcome != ContentPublishOutcome.Ok)
            {
                return Failed(exerciseId, item.Ref, "schedule", schedule);
            }

            scheduled++;
        }

        // Reverse pack order, so on a running clock the pack's first article is the newest. On a paused clock the four tie
        // on scenario time and the read's tie-break picks the lead; all four are calm, so any of them is a calm lead.
        for (var index = toPublish.Count - 1; index >= 0; index--)
        {
            var target = toPublish[index];
            var publish = await RetryLostRaceAsync(() => _funnel.PublishAsync(target, NoSideEffects, content, cancellationToken));
            if (publish.Outcome != ContentPublishOutcome.Ok)
            {
                return Failed(exerciseId, toPublish[index].ToString(), "publish", publish);
            }
        }

        var response = new FillerSeedResponse
        {
            Created = toPublish.Count + scheduled,
            Skipped = skipped,
            Published = toPublish.Count,
            Scheduled = scheduled,
        };
        LogSeeded(exerciseId, caller.ActingHumanId, pack.ExternalSource, response.Created, response.Skipped, response.Published, response.Scheduled);
        return new FillerSeedResult { Outcome = FillerSeedOutcome.Ok, Value = response };
    }

    private static ContentWriteRequest Request(FillerPack pack, FillerPackItem item, Guid outletId, string? cityName) => new()
    {
        Kind = ChannelVocabulary.KindArticle,
        OutletId = outletId.ToString(),
        Headline = item.Headline,
        Dek = item.Dek,
        Kicker = item.Kicker,
        Category = item.Category,
        BylineName = item.BylineName,
        BodyHtml = FillerPack.RenderBody(item.BodyHtml, cityName),

        // storyType is staff-only and never projected to participants (E4-C1).
        Payload = new JsonObject { ["storyType"] = "human_interest" },
        Background = true,
        ExternalSource = pack.ExternalSource,
        ExternalRef = item.Ref,
    };

    /// <summary>
    /// Creates one pack article as a draft. A refusal while the ref is (now) claimed is a concurrent seed that got there
    /// first, a skip: the funnel's pre-check answers <see cref="ContentPublishOutcome.Invalid"/>, and a save that lost on
    /// F01's unique index answers <see cref="ContentPublishOutcome.Conflict"/> with the unit of work cleared, never an
    /// exception. Any other lost race (a lock victim) is retried, up to <see cref="MaxAttempts"/> tries.
    /// </summary>
    private async Task<(ContentPublishResult Result, bool LostToConcurrentSeed)> CreateAsync(
        FillerPack pack, FillerPackItem item, Guid outletId, string? cityName, ContentCaller content, CancellationToken cancellationToken)
    {
        ContentPublishResult created;
        var attempt = 0;
        do
        {
            attempt++;
            created = await _funnel.CreateDraftAsync(Request(pack, item, outletId, cityName), content, cancellationToken);
            if (created.Outcome == ContentPublishOutcome.Ok && created.Item is not null)
            {
                return (created, false);
            }

            if (await IsClaimedAsync(pack.ExternalSource, item.Ref, cancellationToken))
            {
                return (created, true);
            }
        }
        while (created.Outcome == ContentPublishOutcome.Conflict && attempt < MaxAttempts);

        return (created, false);
    }

    /// <summary>
    /// Runs a schedule or publish of an article THIS call created, retrying a lost race (a lock victim; the item is no other
    /// caller's to change) up to <see cref="MaxAttempts"/> tries.
    /// </summary>
    private static async Task<ContentPublishResult> RetryLostRaceAsync(Func<Task<ContentPublishResult>> call)
    {
        ContentPublishResult result;
        var attempt = 0;
        do
        {
            attempt++;
            result = await call();
        }
        while (result.Outcome == ContentPublishOutcome.Conflict && attempt < MaxAttempts);

        return result;
    }

    /// <summary>
    /// The news outlet the pack is filed under: an enabled one first, then by the registry's sort order. A disabled outlet
    /// still counts, as a disabled News channel does: staff may turn it on later.
    /// </summary>
    private async Task<Guid?> NewsOutletAsync(CancellationToken cancellationToken)
    {
        var outlet = await _db.Outlets
            .AsNoTracking()
            .Where(candidate => candidate.ChannelId == ChannelVocabulary.News)
            .OrderByDescending(candidate => candidate.Enabled)
            .ThenBy(candidate => candidate.SortOrder)
            .ThenBy(candidate => candidate.Name)
            .ThenBy(candidate => candidate.Id)
            .Select(candidate => (Guid?)candidate.Id)
            .FirstOrDefaultAsync(cancellationToken);
        return outlet;
    }

    /// <summary>The pack refs already claimed in this exercise, soft-deleted items included (F01's unique index does too).</summary>
    private async Task<HashSet<string>> ClaimedRefsAsync(string externalSource, CancellationToken cancellationToken)
    {
        var refs = await _db.IncludingSoftDeleted<ContentItem>()
            .AsNoTracking()
            .Where(item => item.ExternalSource == externalSource && item.ExternalRef != null)
            .Select(item => item.ExternalRef!)
            .ToListAsync(cancellationToken);
        return refs.ToHashSet(StringComparer.Ordinal);
    }

    /// <summary>Whether one pack ref is claimed now (re-read after a refused create, to tell a lost race from a failure).</summary>
    private Task<bool> IsClaimedAsync(string externalSource, string itemRef, CancellationToken cancellationToken) =>
        _db.IncludingSoftDeleted<ContentItem>()
            .AsNoTracking()
            .AnyAsync(item => item.ExternalSource == externalSource && item.ExternalRef == itemRef, cancellationToken);

    /// <summary>The funnel's scenario "now": the live clock, else the stored instant, else where a cold clock starts.</summary>
    private async Task<DateTimeOffset> ScenarioNowAsync(Guid exerciseId, CancellationToken cancellationToken)
    {
        if (_clock?.CurrentScenarioTime(exerciseId) is { } live)
        {
            return live;
        }

        var stored = (await _exerciseFacts.GetAsync(exerciseId, cancellationToken))?.StoredScenarioTime;
        return ColdClockStart.ResolveInstant(stored, _time.GetUtcNow());
    }

    private FillerSeedResult Failed(Guid exerciseId, string itemRef, string step, ContentPublishResult result)
    {
        LogFunnelRefused(exerciseId, itemRef, step, result.Outcome, string.Join(" ", result.Errors));
        return new FillerSeedResult { Outcome = FillerSeedOutcome.Failed, Detail = FailedMessage };
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "Starter pack {ExternalSource} seeded in exercise {ExerciseId} by staff {ActingHumanId}: created {Created}, skipped {Skipped}, published {Published}, scheduled {Scheduled}.")]
    private partial void LogSeeded(
        Guid exerciseId, string actingHumanId, string externalSource, int created, int skipped, int published, int scheduled);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Error,
        Message = "Starter pack seed in exercise {ExerciseId} stopped: the funnel refused {Step} of {ItemRef} ({Outcome}): {Errors}")]
    private partial void LogFunnelRefused(Guid exerciseId, string itemRef, string step, ContentPublishOutcome outcome, string errors);
}

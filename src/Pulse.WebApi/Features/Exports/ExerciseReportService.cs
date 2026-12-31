namespace Pulse.WebApi.Features.Exports;

using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.CadenceLink;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Roster;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Social.Engagement;

/// <summary>The outcome kind of an <see cref="ExerciseReportService"/> call.</summary>
public enum ExerciseReportOutcome
{
    /// <summary>The report was built; the endpoint returns 200 with it.</summary>
    Ok,

    /// <summary>No exercise scope was resolved; the endpoint returns 401 (fail closed).</summary>
    ScopeUnresolved,

    /// <summary>The resolved scope has no exercise row; the endpoint returns 404.</summary>
    NotFound,

    /// <summary>The request covers more than <see cref="ExerciseReportService.MaxExercisePosts"/> posts; the endpoint returns 413.</summary>
    TooManyPosts,
}

/// <summary>The result of <see cref="ExerciseReportService.BuildAsync"/>.</summary>
public sealed class ExerciseReportResult
{
    private ExerciseReportResult(
        ExerciseReportOutcome outcome, ExerciseReportDto? report, string? reason, ReportDayDto? latestDay = null)
    {
        LatestDay = latestDay;
        Outcome = outcome;
        Report = report;
        Reason = reason;
    }

    /// <summary>Which outcome occurred.</summary>
    public ExerciseReportOutcome Outcome { get; }

    /// <summary>The report; non-null only for <see cref="ExerciseReportOutcome.Ok"/>.</summary>
    public ExerciseReportDto? Report { get; }

    /// <summary>The readable reason for <see cref="ExerciseReportOutcome.TooManyPosts"/>.</summary>
    public string? Reason { get; }

    /// <summary>The latest scenario day, for <see cref="ExerciseReportOutcome.TooManyPosts"/>: a window to offer instead.</summary>
    public ReportDayDto? LatestDay { get; }

    /// <summary>A built report.</summary>
    /// <param name="report">The report.</param>
    /// <returns>An OK result.</returns>
    public static ExerciseReportResult Ok(ExerciseReportDto report) => new(ExerciseReportOutcome.Ok, report, null);

    /// <summary>The fail-closed result for an unresolved scope.</summary>
    /// <returns>A scope-unresolved result.</returns>
    public static ExerciseReportResult ScopeUnresolved() => new(ExerciseReportOutcome.ScopeUnresolved, null, null);

    /// <summary>A resolved scope with no exercise row.</summary>
    /// <returns>A not-found result.</returns>
    public static ExerciseReportResult NotFound() => new(ExerciseReportOutcome.NotFound, null, null);

    /// <summary>Too many posts to list; nothing was built.</summary>
    /// <param name="reason">The readable reason.</param>
    /// <param name="latestDay">The latest scenario day.</param>
    /// <returns>A too-many-posts result.</returns>
    public static ExerciseReportResult TooManyPosts(string reason, ReportDayDto? latestDay) =>
        new(ExerciseReportOutcome.TooManyPosts, null, reason, latestDay);
}

/// <summary>
/// Builds the printable exercise report (demo-feedback story 29, DF-40..DF-42): header, summary, 5-minute activity
/// bins, inject response times, verified-vs-lookalike pairs and the post record for the resolved exercise. Staff world
/// only; the endpoint's staff gate admits any role assigned to the exercise. Scoped lifetime, matching the request's
/// <see cref="PulseDbContext"/>.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (COR-001, XC-001).</b> Exactly as <see cref="PostExportService"/>: the exercise comes only from
/// <see cref="IExerciseContext"/>, an unresolved scope fails closed before any read, every content table (posts,
/// personas, accounts, media, reactions, inject items) is read through its scoped set, and the two unscoped tables are
/// bounded explicitly (<see cref="Enrollment"/> by the exercise id, <see cref="StaffUser"/> by the exercise's own
/// tenant). A parent, author, acting human or inject that does not resolve inside the exercise is left blank. The
/// signer refuses to mint a URL outside the scope (and that refusal is never absorbed).
/// </para>
/// <para>
/// <b>Noise (DF-41).</b> Noise posts are always read for the metrics and the chart; their text and media are read only
/// when noise is a selected source.
/// </para>
/// <para>
/// <b>Filters and limits (stories 30 and 31, DF-43..DF-45).</b> The time window scopes the whole report (DF-45): the
/// header's scenario window and conducted date, the summary, the activity chart, the inject responses and markers, the
/// lookalikes and the omitted-noise count are built from the posts whose printed minute is inside the window
/// (<see cref="ExerciseReportFilter.InWindow"/>). An inject is in the window when its first post is, and its response
/// search runs over every post, so it still reaches 30 minutes past <c>to</c> (DF-42). The sources narrow only the
/// post record (DF-44). With no window every post is in scope, as before. <c>exercise.latestDay</c> is computed over
/// every post, by a query of its own. When more than <see cref="MaxListedPosts"/> posts are listed, the record is withheld (empty, never
/// truncated) and the rest of the report is still built. Only a request that
/// covers more than <see cref="MaxExercisePosts"/> posts is refused (413), by a count before any row is read: the posts
/// in the window and in the 30 minutes after it that the response search needs, or every post without a window.
/// What the window's sections need from outside it (an inject delivered earlier, the author a reply answers, the authors
/// a lookalike is matched against) is read by small queries of its own.
/// </para>
/// <para>
/// <b>Threads (DF-47).</b> The record is threaded over the listed posts only: a reply whose parent is listed follows
/// its thread root at depth 1; a reply whose parent is not listed is a root at its own time.
/// </para>
/// <para>
/// <b>Media.</b> Images carry a signed URL; videos carry their poster (the item's override, else the asset's) as a
/// signed URL, or <c>null</c>. A signing failure (a storage fault) degrades the report to <c>null</c> URLs, logged
/// once, as <c>ParticipantPostProjector</c> degrades the feed; cancellation and
/// <see cref="ExerciseScopeViolationException"/> are not absorbed.
/// </para>
/// <para>
/// <b>Counts.</b> Shown counts (baseline + real), via the concrete <see cref="PostEngagementReader"/> (see
/// <see cref="PostExportService"/> on the interface's zero-count fallback).
/// </para>
/// <para>
/// <b>Telemetry (XC-004).</b> One <c>export.report.viewed</c> event per built report, actor the staff human, payload
/// <c>{ posts }</c> (the listed post count, 0 when the record is withheld) only.
/// </para>
/// </remarks>
public sealed partial class ExerciseReportService
{
    /// <summary>The most posts one report's record lists; above it the record is withheld (DF-43).</summary>
    public const int MaxListedPosts = 5_000;

    /// <summary>The most posts one report reads; above it the request is refused with 413 (DF-43, amended by #845).</summary>
    public const int MaxExercisePosts = 50_000;

    /// <summary>The XC-004 event type.</summary>
    public const string ViewedEventType = "export.report.viewed";

    /// <summary>
    /// Ids per <c>Contains</c> read (EF Core 10 expands a parameter collection into scalar parameters, and SQL Server
    /// accepts at most 2,100 per command). The default for <see cref="ExerciseReportLimits.IdChunk"/>.
    /// </summary>
    public const int IdChunk = 500;

    private const string SystemActorKind = "system";
    private const string SystemChannel = "system";
    private const string TimeOfDayFormat = "HH:mm";
    private const string DateFormat = "yyyy-MM-dd";

    private static readonly TimeSpan LastMinuteOfDay = new(23, 59, 0);

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly PostEngagementReader _engagementReader;
    private readonly ExerciseFactsReader _exerciseFacts;
    private readonly ICurrentStaffSessionAccessor _currentStaffSession;
    private readonly IMediaUrlSigner _mediaUrlSigner;
    private readonly TimeProvider _timeProvider;
    private readonly IExerciseClock? _exerciseClock;
    private readonly ILogger<ExerciseReportService> _logger;
    private readonly ExerciseReportLimits _limits;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request's persistence context.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope, the only source of "which exercise".</param>
    /// <param name="engagementReader">The real like/repost/reply counts.</param>
    /// <param name="exerciseFacts">The exercise's name, time zone, tenant and stored scenario time.</param>
    /// <param name="currentStaffSession">The acting staff human, for the telemetry actor.</param>
    /// <param name="mediaUrlSigner">Mints read URLs for in-scope media.</param>
    /// <param name="timeProvider">The server clock (prepared-at, shown in the exercise zone, and telemetry wall clock).</param>
    /// <param name="exerciseClock">The live scenario clock, when the host runs one (telemetry scenario time).</param>
    /// <param name="logger">Diagnostics for a failed signing batch; optional.</param>
    /// <param name="limits">The size limits; <see cref="ExerciseReportLimits.Default"/> unless a host registers others.</param>
    public ExerciseReportService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        PostEngagementReader engagementReader,
        ExerciseFactsReader exerciseFacts,
        ICurrentStaffSessionAccessor currentStaffSession,
        IMediaUrlSigner mediaUrlSigner,
        TimeProvider timeProvider,
        IExerciseClock? exerciseClock = null,
        ILogger<ExerciseReportService>? logger = null,
        ExerciseReportLimits? limits = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(engagementReader);
        ArgumentNullException.ThrowIfNull(exerciseFacts);
        ArgumentNullException.ThrowIfNull(currentStaffSession);
        ArgumentNullException.ThrowIfNull(mediaUrlSigner);
        ArgumentNullException.ThrowIfNull(timeProvider);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _engagementReader = engagementReader;
        _exerciseFacts = exerciseFacts;
        _currentStaffSession = currentStaffSession;
        _mediaUrlSigner = mediaUrlSigner;
        _timeProvider = timeProvider;
        _exerciseClock = exerciseClock;
        _logger = logger ?? NullLogger<ExerciseReportService>.Instance;
        _limits = limits ?? ExerciseReportLimits.Default;
        ArgumentOutOfRangeException.ThrowIfLessThan(_limits.IdChunk, 1, nameof(limits));
    }

    /// <summary>Builds the report for the resolved exercise and records one viewed event.</summary>
    /// <param name="filter">The post record's filters (noise is always counted in the metrics, DF-41).</param>
    /// <param name="cancellationToken">The request-aborted token.</param>
    /// <returns>The result the endpoint maps to a status.</returns>
    public async Task<ExerciseReportResult> BuildAsync(ExerciseReportFilter filter, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(filter);

        var scope = _exerciseContext.CurrentExerciseId;
        if (scope is null || scope.Value == Guid.Empty)
        {
            return ExerciseReportResult.ScopeUnresolved();
        }

        var exerciseId = scope.Value;
        var facts = await _exerciseFacts.GetAsync(exerciseId, cancellationToken);
        if (facts is null)
        {
            return ExerciseReportResult.NotFound();
        }

        // 1. The posts this request covers, and the facts that span the exercise whatever the window.
        var includeNoise = filter.IncludesNoise;
        var zone = ExerciseDay.ResolveTimeZone(facts.TimeZone);
        var now = _timeProvider.GetUtcNow();
        var conduct = await ReadConductAsync(exerciseId, facts, now, cancellationToken);
        var latestPostAt = await ConductPosts(conduct).MaxAsync(post => (DateTimeOffset?)post.CreatedScenarioTime, cancellationToken);
        var latestDay = LatestDay(latestPostAt, zone);
        var covered = CoveredPosts(filter, zone);

        // Refuse an oversize request before reading any rows.
        var coveredCount = await covered.CountAsync(cancellationToken);
        if (coveredCount > _limits.MaxExercisePosts)
        {
            return ExerciseReportResult.TooManyPosts(TooManyPostsReason(coveredCount, filter.HasWindow), latestDay);
        }

        // 2. Those posts (noise included, for the metrics); noise text only when noise is a selected source.
        var everyPost = await covered
            .OrderBy(post => post.CreatedScenarioTime)
            .ThenBy(post => post.CreatedWallClock)
            .ThenBy(post => post.Id)
            .Select(post => new PostRow(
                post.Id,
                post.AuthorPersonaId,
                includeNoise || post.Origin != PostExportLabels.NoiseOrigin ? post.Body : null,
                post.CreatedScenarioTime,
                post.CreatedWallClock,
                post.Origin,
                post.ActingHumanId,
                post.InjectId,
                post.ParentPostId,
                post.DeletedAt,
                post.BaselineLikeCount,
                post.BaselineRepostCount,
                post.BaselineReplyCount,
                post.PinnedForAllAt,
                post.EditCount,
                post.LastEditedScenarioTime,
                post.IsSetupContent))
            .Take(_limits.MaxExercisePosts + 1)
            .ToListAsync(cancellationToken);

        // Posts keep arriving between the count and this read, so the ceiling is checked again on what was read.
        if (everyPost.Count > _limits.MaxExercisePosts)
        {
            return ExerciseReportResult.TooManyPosts(TooManyPostsReason(everyPost.Count, filter.HasWindow), latestDay);
        }

        // 3. The window in effect scopes every section (DF-45); the sources narrow only the record (DF-44). The record
        //    is withheld whole (never truncated) above the limit (DF-43).
        //    Posts made while the exercise was prepared are in none of it (#1115); `everyPost` only names what a listed
        //    reply answers and which account a lookalike imitates.
        var posts = everyPost.Where(post => !conduct.IsSetup(post)).ToList();
        var scoped = filter.HasWindow
            ? posts.Where(post => filter.InWindow(post.CreatedScenarioTime, zone)).ToList()
            : posts;
        var (scenarioStart, scenarioEnd) = HeaderWindow(scoped, conduct, filter.HasWindow);
        var matching = scoped.Where(post => filter.Matches(post.Origin, post.CreatedScenarioTime, zone)).ToList();
        var withheld = matching.Count > _limits.MaxListedPosts;
        List<PostRow> listed = withheld ? [] : matching;

        // Every covered post's facts for the inject delivery and the DF-42 response search (it reaches past the window's end);
        // the in-window facts for the chart and the busiest window.
        var postFacts = posts.ConvertAll(ToFact);
        var scopedFacts = filter.HasWindow ? scoped.ConvertAll(ToFact) : postFacts;

        // 4. The small per-exercise lookups.
        var lookups = await ReadLookupsAsync(exerciseId, facts.OrganizationId, cancellationToken);

        // 5. Lookalikes: each lookalike is matched against every author in the exercise, then shown only when both
        //    sides posted inside the window (story 32). Matching over in-window authors alone would let a shorter
        //    verified prefix stand in for the real account when that account posted only outside the window.
        //    Decided before engagement, so only the paired personas' in-window posts need counts beyond the list.
        var authorIds = filter.HasWindow
            ? await _dbContext.Posts.AsNoTracking().Select(post => post.AuthorPersonaId).Distinct().ToHashSetAsync(cancellationToken)
            : everyPost.Select(post => post.AuthorPersonaId).ToHashSet();
        var windowAuthorIds = scoped.Select(post => post.AuthorPersonaId).ToHashSet();
        // Controller-named pairs (DF-49, story 33) join the handle matches and replace a lookalike's own handle match;
        // they follow the same window rule, and a target that is not an author or no longer verified is skipped.
        var pairs = ExerciseReportBuilder.MergeLookalikePairs(
                lookups.Personas.Values
                    .Where(persona => authorIds.Contains(persona.Id))
                    .Select(persona => new ReportLookalikeCandidate(
                        persona.Id, persona.Handle, persona.Verified, persona.ImitatesPersonaId)))
            .Where(pair => windowAuthorIds.Contains(pair.Verified.Id) && windowAuthorIds.Contains(pair.Lookalike.Id))
            .ToArray();
        var pairedPersonas = pairs.SelectMany(pair => new[] { pair.Verified.Id, pair.Lookalike.Id }).ToHashSet();

        var engagementIds = listed.Select(post => post.Id)
            .Concat(scoped.Where(post => pairedPersonas.Contains(post.AuthorPersonaId)).Select(post => post.Id))
            .Distinct()
            .ToArray();
        var engagement = await ReadEngagementAsync(engagementIds, cancellationToken);

        // 6. Media for the listed posts, avatars for their authors, signed in one batch.
        var media = await ReadMediaAsync(listed.Select(post => post.Id).ToHashSet(), includeNoise, cancellationToken);
        var listedAuthorIds = listed.Select(post => post.AuthorPersonaId).ToHashSet();
        var avatars = await ReadAvatarsAsync(listedAuthorIds, cancellationToken);
        var urls = await SignAsync(media, avatars.Values, cancellationToken);

        // 7. Assemble.
        var chartBinMinutes = ExerciseReportBuilder.ChartBinMinutes(scopedFacts);
        var bins = ExerciseReportBuilder.BuildBins(scopedFacts, chartBinMinutes);
        var deliveredEarlier = await ReadInjectsDeliveredBeforeAsync(filter, zone, conduct, cancellationToken);
        var injects = BuildInjects(posts, deliveredEarlier, postFacts, lookups, bins, chartBinMinutes, filter, zone);
        var parentAuthors = await ReadParentAuthorsAsync(everyPost, listed, cancellationToken);
        var busiest = ExerciseReportBuilder.BusiestFiveMinutes(scopedFacts);
        var omittedSetup = filter.HasWindow
            ? await CountSetupPostsAsync(conduct, cancellationToken)
            : everyPost.Count - posts.Count;

        var report = new ExerciseReportDto
        {
            Exercise = new ReportExerciseDto
            {
                Name = facts.Name,
                TimeZone = string.IsNullOrWhiteSpace(facts.TimeZone) ? ExerciseDay.UtcZoneId : facts.TimeZone,
                ScenarioStart = scenarioStart is { } start ? FormatAt(start, zone) : null,
                ScenarioEnd = scenarioEnd is { } end ? FormatAt(end, zone) : null,
                ConductedDate = (conduct.Started ?? scenarioStart) is { } conducted
                    ? TimeZoneInfo.ConvertTime(conducted, zone).ToString(DateFormat, CultureInfo.InvariantCulture)
                    : null,
                PreparedAt = FormatAt(now, zone),
                LatestDay = latestDay,
                SpansMultipleDays = SpansMultipleDays(
                    scoped, listed, injects.RespondedAt.Concat(ReserveFiredAt(lookups, filter, zone)), zone),
                ScenarioNow = ExerciseReportBuilder.ScenarioNow(
                        _exerciseClock?.CurrentScenarioTime(exerciseId) ?? facts.StoredScenarioTime,
                        latestPostAt) is { } scenarioNow
                    ? FormatAt(scenarioNow, zone)
                    : null,
            },
            Summary = new ReportSummaryDto
            {
                Participants = lookups.SignedInParticipants,
                Posts = scoped.Count,
                Replies = scoped.Count(post => post.ParentPostId is not null),
                InjectsDelivered = injects.Responses.Count,
                MedianResponseMinutes = injects.Median,
                BusiestWindow = busiest is null
                    ? null
                    : new ReportBusiestWindowDto { Start = FormatAt(busiest.Start, zone), Posts = busiest.Total },
                PostsEdited = scoped.Count(post => post.EditCount > 0),
                PostsTakenDown = scoped.Count(post => post.DeletedAt is not null),
                BySource = new ReportSourceCountsDto
                {
                    Participant = scoped.Count(post => ExerciseReportBuilder.Series(post.Origin) == ReportSeries.Participant),
                    Controller = scoped.Count(post => ExerciseReportBuilder.Series(post.Origin) == ReportSeries.Controller),
                    Scripted = scoped.Count(post => ExerciseReportBuilder.Series(post.Origin) == ReportSeries.Scripted),
                    Engine = scoped.Count(post => ExerciseReportBuilder.Series(post.Origin) == ReportSeries.Engine),
                    Noise = scoped.Count(post => ExerciseReportBuilder.Series(post.Origin) == ReportSeries.Noise),
                },
            },
            Activity = new ReportActivityDto
            {
                BinMinutes = chartBinMinutes,
                Bins = bins.Select(bin => new ReportActivityBinDto
                {
                    Start = FormatAt(bin.Start, zone),
                    Participant = bin.Participant,
                    Controller = bin.Controller,
                    Scripted = bin.Scripted,
                    Engine = bin.Engine,
                    Noise = bin.Noise,
                }).ToArray(),
                InjectMarkers = injects.Markers,
            },
            InjectResponses = injects.Responses,
            ReserveInjects = BuildReserve(lookups, filter, zone),
            Lookalikes = pairs.Select(pair => ToLookalike(
                ToAccount(pair.Verified.Id, scoped, lookups, engagement),
                ToAccount(pair.Lookalike.Id, scoped, lookups, engagement),
                pair.Named)).ToArray(),
            Posts = BuildPosts(parentAuthors, listed, lookups, engagement, media, avatars, urls, zone),
            OmittedNoiseCount = includeNoise ? 0 : scoped.Count(post => ExerciseReportBuilder.IsNoise(post.Origin)),
            OmittedSetupCount = omittedSetup,
            PostRecord = new ReportPostRecordDto
            {
                Matching = matching.Count,
                Limit = _limits.MaxListedPosts,
                Withheld = withheld,
                Sources = filter.Sources,
                From = ExerciseReportFilter.Format(filter.From),
                To = ExerciseReportFilter.Format(filter.To),
            },
        };

        // 8. One XC-004 event, stamped from the same clock read as preparedAt.
        var staff = await _currentStaffSession.GetCurrentStaffSessionAsync(cancellationToken);
        _dbContext.TelemetryEvents.Add(BuildViewedEvent(exerciseId, facts, staff, lookups, listed.Count, now));
        await _dbContext.SaveChangesAsync(cancellationToken);

        return ExerciseReportResult.Ok(report);
    }

    private string TooManyPostsReason(int count, bool windowed) => string.Create(
        CultureInfo.InvariantCulture,
        $"This {(windowed ? "time window" : "exercise")} has {count:N0} posts. A report can cover up to {_limits.MaxExercisePosts:N0}. Choose a shorter time window.");

    private static string FormatAt(DateTimeOffset instant, TimeZoneInfo zone) =>
        PostExportLabels.ScenarioTime(instant, zone);

    private static ReportPostFact ToFact(PostRow post) => new(
        post.Id, post.AuthorPersonaId, post.Origin, post.CreatedScenarioTime, post.CreatedWallClock, post.ParentPostId, post.Body);

    /// <summary>The latest post's exercise-zone scenario date as 00:00..23:59 window bounds; <c>null</c> with no posts.</summary>
    private static ReportDayDto? LatestDay(DateTimeOffset? latestPostAt, TimeZoneInfo zone)
    {
        if (latestPostAt is not { } latest)
        {
            return null;
        }

        var day = TimeZoneInfo.ConvertTime(latest, zone).Date;
        return new ReportDayDto
        {
            From = ExerciseReportFilter.Format(day)!,
            // 23:59 inside the day itself: a post on 9999-12-31 must not overflow into a day that does not exist.
            To = ExerciseReportFilter.Format(day.Add(LastMinuteOfDay))!,
        };
    }

    /// <summary>
    /// Whether the printed times fall on more than one exercise-zone date: in-scope post times, inject first-response
    /// times, the times reserve injects were fired (one marked as fired has no post) and the listed posts' takedown and last-edit times (inject delivery times are in-scope post times).
    /// </summary>
    private static bool SpansMultipleDays(
        List<PostRow> scoped, List<PostRow> listed, IEnumerable<DateTimeOffset> injectTimes, TimeZoneInfo zone)
    {
        var instants = scoped.Select(post => post.CreatedScenarioTime)
            .Concat(injectTimes)
            .Concat(listed.Select(post => post.DeletedAt).OfType<DateTimeOffset>())
            .Concat(listed.Where(post => post.EditCount > 0).Select(post => post.LastEditedScenarioTime).OfType<DateTimeOffset>());

        DateTime? first = null;
        foreach (var instant in instants)
        {
            var date = TimeZoneInfo.ConvertTime(instant, zone).Date;
            if (first is null)
            {
                first = date;
            }
            else if (first.Value != date)
            {
                return true;
            }
        }

        return false;
    }

    private static string FormatTime(DateTimeOffset instant, TimeZoneInfo zone) =>
        TimeZoneInfo.ConvertTime(instant, zone).ToString(TimeOfDayFormat, CultureInfo.InvariantCulture);

    /// <summary>
    /// The delivered injects whose first inject post is in the window (so none of <paramref name="deliveredEarlier"/>),
    /// each with its DF-42 response searched over every covered post (<paramref name="facts"/>), so a response up to 30 minutes past <c>to</c> still counts.
    /// </summary>
    private static InjectSection BuildInjects(
        List<PostRow> posts,
        IReadOnlySet<Guid> deliveredEarlier,
        List<ReportPostFact> facts,
        ReportLookups lookups,
        IReadOnlyList<ReportActivityBin> bins,
        int binMinutes,
        ExerciseReportFilter filter,
        TimeZoneInfo zone)
    {
        // An inject's posts are those whose InjectId names the item (InjectPostRequestFactory writes item.Id) AND whose
        // origin is the server-stamped "inject": InjectId is accepted on ordinary posts too, so a participant or
        // controller post naming a fired item must not move its delivery time or add its author to the @mention rule.
        var postsByInject = new Dictionary<Guid, List<PostRow>>();
        foreach (var post in posts)
        {
            if (string.Equals(post.Origin, ExerciseReportBuilder.InjectOrigin, StringComparison.Ordinal)
                && Guid.TryParse(post.InjectId, out var itemId) && lookups.Injects.TryGetValue(itemId, out var item) && item.Delivered
                && !deliveredEarlier.Contains(itemId))
            {
                if (!postsByInject.TryGetValue(itemId, out var list))
                {
                    list = [];
                    postsByInject[itemId] = list;
                }

                list.Add(post);
            }
        }

        var binsStart = bins.Count == 0 ? (DateTimeOffset?)null : bins[0].Start;
        var delivered = postsByInject
            .Select(entry => new
            {
                Item = lookups.Injects[entry.Key],
                Posts = entry.Value,
                First = entry.Value.Min(post => post.CreatedScenarioTime),
            })
            .Where(entry => filter.InWindow(entry.First, zone))
            .OrderBy(entry => entry.First)
            .ThenBy(entry => entry.Item.Ref ?? entry.Item.Title, StringComparer.OrdinalIgnoreCase)
            .ToArray();

        var responses = new List<ReportInjectResponseDto>(delivered.Length);
        var markers = new List<ReportInjectMarkerDto>(delivered.Length);
        var minutes = new List<double>();
        var respondedAt = new List<DateTimeOffset>();

        foreach (var entry in delivered)
        {
            var postIds = entry.Posts.Select(post => post.Id).ToHashSet();
            var handles = entry.Posts
                .Select(post => lookups.Personas.GetValueOrDefault(post.AuthorPersonaId)?.Handle)
                .OfType<string>()
                .ToArray();

            var response = ExerciseReportBuilder.FirstResponse(entry.First, postIds, handles, facts);
            double? responseMinutes = null;
            string? respondedAs = null;
            if (response is not null)
            {
                responseMinutes = ExerciseReportBuilder.ResponseMinutes(entry.First, response.ScenarioTime);
                minutes.Add(responseMinutes.Value);
                respondedAt.Add(response.ScenarioTime);
                var handle = PostExportLabels.Handle(lookups.Personas.GetValueOrDefault(response.AuthorPersonaId)?.Handle);
                respondedAs = handle.Length == 0 ? null : handle;
            }

            responses.Add(new ReportInjectResponseDto
            {
                Ref = entry.Item.Ref,
                Title = entry.Item.Title,
                DeliveredAt = FormatAt(entry.First, zone),
                FirstResponseAt = response is null ? null : FormatAt(response.ScenarioTime, zone),
                ResponseMinutes = responseMinutes,
                RespondedAsHandle = respondedAs,
            });

            if (binsStart is { } start)
            {
                var index = ExerciseReportBuilder.BinIndex(start, entry.First, binMinutes);
                if (index >= 0 && index < bins.Count)
                {
                    markers.Add(new ReportInjectMarkerDto
                    {
                        Ref = entry.Item.Ref,
                        Title = entry.Item.Title,
                        At = FormatAt(entry.First, zone),
                        BinIndex = (int)index,
                    });
                }
            }
        }

        return new InjectSection(responses, markers, ExerciseReportBuilder.Median(minutes), respondedAt);
    }

    /// <summary>
    /// The injects held in Reserve (PDF-13): fired ones in the window by the time they were fired, then the unused ones by
    /// title. An unused one has no time, so the window does not narrow it.
    /// </summary>
    private static List<ReportReserveInjectDto> BuildReserve(
        ReportLookups lookups, ExerciseReportFilter filter, TimeZoneInfo zone) =>
        lookups.Injects.Values
            .Where(item => item.InReserve && (item.FiredAt is not { } at || filter.InWindow(at, zone)))
            .OrderBy(item => item.FiredAt ?? DateTimeOffset.MaxValue)
            .ThenBy(item => item.Title, StringComparer.OrdinalIgnoreCase)
            .Select(item => new ReportReserveInjectDto
            {
                Ref = item.Ref,
                Title = item.Title,
                FiredAt = item.FiredAt is { } at ? FormatAt(at, zone) : null,
            })
            .ToList();

    private static IEnumerable<DateTimeOffset> ReserveFiredAt(
        ReportLookups lookups, ExerciseReportFilter filter, TimeZoneInfo zone) =>
        lookups.Injects.Values
            .Where(item => item.InReserve)
            .Select(item => item.FiredAt)
            .OfType<DateTimeOffset>()
            .Where(at => filter.InWindow(at, zone));

    private static ReportLookalikeDto ToLookalike(ReportAccountDto verified, ReportAccountDto lookalike, bool named) => new()
    {
        Verified = verified,
        Lookalike = lookalike,
        Named = named,
        Outdrew = ExerciseReportBuilder.LookalikeOutdrew(verified.Likes + verified.Reposts, lookalike.Likes + lookalike.Reposts),
    };

    private static ReportAccountDto ToAccount(
        Guid personaId,
        List<PostRow> posts,
        ReportLookups lookups,
        IReadOnlyDictionary<Guid, PostEngagement> engagement)
    {
        var persona = lookups.Personas[personaId];
        var authored = posts.Where(post => post.AuthorPersonaId == personaId).ToList();
        var likes = ExerciseReportBuilder.SumShown(authored.Select(post =>
            (post.BaselineLikeCount, engagement.GetValueOrDefault(post.Id)?.RealLike ?? 0)));
        var reposts = ExerciseReportBuilder.SumShown(authored.Select(post =>
            (post.BaselineRepostCount, engagement.GetValueOrDefault(post.Id)?.RealRepost ?? 0)));

        return new ReportAccountDto
        {
            Handle = PostExportLabels.Handle(persona.Handle),
            DisplayName = persona.DisplayName,
            Verified = persona.Verified,
            Likes = likes,
            Reposts = reposts,
            Posts = authored.Count,
        };
    }

    private static ReportPostDto[] BuildPosts(
        IReadOnlyDictionary<Guid, Guid> authorOf,
        List<PostRow> listed,
        ReportLookups lookups,
        IReadOnlyDictionary<Guid, PostEngagement> engagement,
        ILookup<Guid, MediaRow> media,
        IReadOnlyDictionary<Guid, MediaAsset> avatars,
        IReadOnlyDictionary<Guid, string> urls,
        TimeZoneInfo zone)
    {
        // Threads (DF-47) over the listed posts only: roots in record order, each followed by its listed descendants.
        var slots = ExerciseReportBuilder.Thread(listed.ConvertAll(post => new ReportThreadPost(post.Id, post.ParentPostId)));

        return slots.Select(slot =>
        {
            var post = listed[slot.Index];
            var author = lookups.Personas.GetValueOrDefault(post.AuthorPersonaId);
            var real = engagement.GetValueOrDefault(post.Id);

            string? parentId = null;
            string? replyToHandle = null;
            if (post.ParentPostId is { } parent && authorOf.TryGetValue(parent, out var parentAuthorId))
            {
                parentId = parent.ToString();
                var handle = PostExportLabels.Handle(lookups.Personas.GetValueOrDefault(parentAuthorId)?.Handle);
                replyToHandle = handle.Length == 0 ? null : handle;
            }

            string? avatarUrl = null;
            if (author is not null && avatars.TryGetValue(author.Id, out var avatar))
            {
                avatarUrl = urls.GetValueOrDefault(avatar.Id);
            }

            return new ReportPostDto
            {
                Id = post.Id.ToString(),
                ScenarioAt = FormatAt(post.CreatedScenarioTime, zone),
                ScenarioTime = FormatTime(post.CreatedScenarioTime, zone),
                Author = new ReportAuthorDto
                {
                    Handle = PostExportLabels.Handle(author?.Handle),
                    DisplayName = author?.DisplayName ?? string.Empty,
                    Verified = author?.Verified ?? false,
                    AvatarUrl = avatarUrl,
                },
                Source = ExerciseReportBuilder.Source(post.Origin),
                PostedBy = ResolvePostedBy(post, lookups),
                InjectRef = ResolveInjectRef(post.InjectId, lookups),
                ReplyToHandle = replyToHandle,
                ParentPostId = parentId,
                Text = post.Body ?? string.Empty,
                Media = media[post.Id].OrderBy(row => row.Order).Select(row => ToMedia(row, urls)).ToArray(),
                Likes = post.BaselineLikeCount + (real?.RealLike ?? 0),
                Reposts = post.BaselineRepostCount + (real?.RealRepost ?? 0),
                Replies = post.BaselineReplyCount + (real?.RealReply ?? 0),
                PinnedForAll = post.PinnedForAllAt is not null,
                TakenDownAt = post.DeletedAt is { } deletedAt ? FormatAt(deletedAt, zone) : null,
                EditCount = post.EditCount,
                LastEditedAt = post.EditCount > 0 && post.LastEditedScenarioTime is { } editedAt ? FormatAt(editedAt, zone) : null,
                ThreadRootId = slot.ThreadRootId.ToString(),
                Depth = slot.Depth,
            };
        }).ToArray();
    }

    private static ReportMediaDto ToMedia(MediaRow row, IReadOnlyDictionary<Guid, string> urls)
    {
        var isVideo = string.Equals(row.Asset.Kind, MediaKinds.Video, StringComparison.Ordinal);
        var url = isVideo
            ? row.Poster is { } poster ? urls.GetValueOrDefault(poster.Id) : null
            : urls.GetValueOrDefault(row.Asset.Id);

        return new ReportMediaDto
        {
            Kind = isVideo ? MediaKinds.Video : MediaKinds.Image,
            Url = url,
            Alt = row.Alt,
            DurationSec = isVideo ? row.Asset.DurationSec : null,
            Width = row.Asset.Width,
            Height = row.Asset.Height,
        };
    }

    private static string? ResolvePostedBy(PostRow post, ReportLookups lookups)
    {
        if (PostExportLabels.HasNoActingHuman(post.Origin) || string.IsNullOrWhiteSpace(post.ActingHumanId))
        {
            return null;
        }

        var name = lookups.Humans.GetValueOrDefault(post.ActingHumanId);
        return string.IsNullOrWhiteSpace(name) ? null : name;
    }

    /// <summary>
    /// As <see cref="PostExportService"/>: a GUID names an inject item, resolved only inside this exercise (deleted
    /// items included); a non-GUID inject id is written raw.
    /// </summary>
    private static string? ResolveInjectRef(string? injectId, ReportLookups lookups)
    {
        if (string.IsNullOrWhiteSpace(injectId))
        {
            return null;
        }

        if (!Guid.TryParse(injectId, out var itemId))
        {
            return injectId;
        }

        // The post's own label keeps the title fallback (story 31 changes only the inject table's and markers' ref).
        return lookups.Injects.TryGetValue(itemId, out var item) ? item.Ref ?? item.Title : null;
    }

    private async Task<ReportLookups> ReadLookupsAsync(Guid exerciseId, Guid organizationId, CancellationToken cancellationToken)
    {
        var personas = await _dbContext.Personas
            .AsNoTracking()
            .Select(persona => new PersonaLabel(
                persona.Id, persona.Handle, persona.DisplayName, persona.Verified, persona.AvatarMediaId, persona.ImitatesPersonaId))
            .ToDictionaryAsync(persona => persona.Id, cancellationToken);

        // identity-auth-roles/16: the exercise's STAFF enrollments (Enrollment is IExerciseScoped, so the central filter
        // confines it to the resolved exercise; the predicate is explicit too); StaffUser is bounded by the exercise's
        // own tenant. Same join as PostExportService.
        var staff = await (
            from assignment in _dbContext.Enrollments.Active().AsNoTracking().Where(EnrollmentRoles.IsStaffEnrollment)
            where assignment.ExerciseId == exerciseId
            join staffUser in _dbContext.StaffUsers.AsNoTracking().InOrganization(organizationId)
                on assignment.PersonId equals (Guid?)staffUser.Id
            select new { staffUser.Id, staffUser.DisplayName, assignment.Role }).ToListAsync(cancellationToken);

        var accounts = await _dbContext.Accounts
            .AsNoTracking()
            .Select(account => new { account.Id, account.ActingHumanId, account.DisplayName, account.Enrollment.Role, account.LastLoginAt })
            .ToListAsync(cancellationToken);

        var humans = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var account in accounts)
        {
            humans.TryAdd(account.Id.ToString(), account.DisplayName);
            if (!string.IsNullOrWhiteSpace(account.ActingHumanId))
            {
                humans.TryAdd(account.ActingHumanId, account.DisplayName);
            }
        }

        var staffRoles = new Dictionary<Guid, string>();
        foreach (var member in staff)
        {
            humans[member.Id.ToString()] = member.DisplayName;
            staffRoles.TryAdd(member.Id, member.Role);
        }

        // Participant-world roles (participant, and pio: a participant bound to an org persona) that signed in.
        var signedIn = accounts.Count(account => RosterRoles.IsRosterRole(account.Role) && account.LastLoginAt is not null);

        var injects = await _dbContext.InjectItems
            .AsNoTracking()
            .Select(item => new { item.Id, item.Title, item.ExternalRef, item.FiredScenarioTime, item.DeletedAt, item.IsReserve })
            .ToDictionaryAsync(
                item => item.Id,
                item => new InjectLabel(
                    CadencePushService.InjectNumberOf(item.ExternalRef),
                    item.Title,
                    item.FiredScenarioTime is not null && item.DeletedAt is null,
                    item.IsReserve && item.DeletedAt is null,
                    item.FiredScenarioTime),
                cancellationToken);

        return new ReportLookups(personas, humans, staffRoles, injects, signedIn);
    }

    private async Task<IReadOnlyDictionary<Guid, PostEngagement>> ReadEngagementAsync(Guid[] ids, CancellationToken cancellationToken)
    {
        var all = new Dictionary<Guid, PostEngagement>();
        foreach (var chunk in ids.Chunk(_limits.IdChunk))
        {
            var page = await _engagementReader.GetAsync(chunk, viewerPersonaId: null, cancellationToken);
            foreach (var (id, value) in page)
            {
                all[id] = value;
            }
        }

        return all;
    }

    /// <summary>
    /// The listed posts' media items with their assets and effective posters (the item's override wins, DP-3), read in
    /// batches of <see cref="ExerciseReportLimits.IdChunk"/> listed post ids: each batch is one query restricted in SQL
    /// to its ids, so no other post's media is loaded and no command passes SQL Server's parameter limit. Every join
    /// runs through the scoped sets, so no item, asset or poster from another exercise can join. Each post falls in
    /// exactly one batch, and slot order is applied per post when the record is built. Nothing is read when nothing
    /// is listed (an empty or withheld record).
    /// </summary>
    private async Task<ILookup<Guid, MediaRow>> ReadMediaAsync(
        HashSet<Guid> listedIds, bool includeNoise, CancellationToken cancellationToken)
    {
        if (listedIds.Count == 0)
        {
            return Array.Empty<MediaRow>().ToLookup(row => row.PostId);
        }

        var rows = new List<MediaRow>();
        foreach (var chunk in listedIds.Chunk(_limits.IdChunk))
        {
            var page = await (
                    from item in _dbContext.PostMediaItems.AsNoTracking()
                    where chunk.Contains(item.PostId)
                    join post in _dbContext.Posts.AsNoTracking() on item.PostId equals post.Id
                    where includeNoise || post.Origin != PostExportLabels.NoiseOrigin
                    join asset in _dbContext.MediaAssets.AsNoTracking() on item.MediaAssetId equals asset.Id
                    join poster in _dbContext.MediaAssets.AsNoTracking()
                        on item.PosterMediaAssetId ?? asset.PosterMediaAssetId equals (Guid?)poster.Id into posters
                    from poster in posters.DefaultIfEmpty()
                    select new { item.PostId, item.Order, item.Alt, Asset = asset, Poster = poster })
                .ToListAsync(cancellationToken);

            rows.AddRange(page.Select(row => new MediaRow(row.PostId, row.Order, row.Alt, row.Asset, row.Poster)));
        }

        return rows.ToLookup(row => row.PostId);
    }

    /// <summary>The avatar asset per listed author, read through the scoped sets.</summary>
    private async Task<IReadOnlyDictionary<Guid, MediaAsset>> ReadAvatarsAsync(
        HashSet<Guid> authorIds, CancellationToken cancellationToken)
    {
        if (authorIds.Count == 0)
        {
            return new Dictionary<Guid, MediaAsset>();
        }

        var rows = await (
                from persona in _dbContext.Personas.AsNoTracking()
                where persona.AvatarMediaId != null
                join asset in _dbContext.MediaAssets.AsNoTracking() on persona.AvatarMediaId equals (Guid?)asset.Id
                select new { PersonaId = persona.Id, Asset = asset })
            .ToListAsync(cancellationToken);

        return rows
            .Where(row => authorIds.Contains(row.PersonaId))
            .ToDictionary(row => row.PersonaId, row => row.Asset);
    }

    /// <summary>
    /// One signer call for every image, poster and avatar. A storage fault degrades the report to <c>null</c> URLs
    /// (logged once); cancellation and a scope violation are not absorbed, as in <c>ParticipantPostProjector</c>.
    /// </summary>
    private async Task<IReadOnlyDictionary<Guid, string>> SignAsync(
        ILookup<Guid, MediaRow> media, IEnumerable<MediaAsset> avatars, CancellationToken cancellationToken)
    {
        var assets = media
            .SelectMany(group => group)
            .SelectMany(row => string.Equals(row.Asset.Kind, MediaKinds.Video, StringComparison.Ordinal)
                ? row.Poster is null ? [] : new[] { row.Poster }
                : new[] { row.Asset })
            .Concat(avatars)
            .DistinctBy(asset => asset.Id)
            .ToArray();

        if (assets.Length == 0)
        {
            return new Dictionary<Guid, string>();
        }

        try
        {
            return await _mediaUrlSigner.GetReadUrlsAsync(assets, cancellationToken);
        }
#pragma warning disable CA1031 // A storage fault must degrade the report to null URLs, never fail it.
        catch (Exception ex) when (ex is not OperationCanceledException and not ExerciseScopeViolationException)
        {
            LogSigningFailed(ex, assets.Length);
            return new Dictionary<Guid, string>();
        }
#pragma warning restore CA1031
    }

    private TelemetryEvent BuildViewedEvent(
        Guid exerciseId,
        ExerciseFacts facts,
        CurrentStaffSession? staff,
        ReportLookups lookups,
        int listedPosts,
        DateTimeOffset now)
    {
        string? role = null;
        if (staff is not null)
        {
            lookups.StaffRoles.TryGetValue(staff.StaffUserId, out role);
        }

        return new TelemetryEvent
        {
            EventId = Guid.NewGuid().ToString(),
            SchemaVersion = "v0",
            ExerciseId = exerciseId,
            EventType = ViewedEventType,
            Channel = SystemChannel,
            Actor = new TelemetryActor
            {
                Kind = SystemActorKind,

                // Off-envelope empty strings are null-omitted (the v0 schema types these as optional non-empty).
                ActingHumanId = staff?.StaffUserId.ToString(),
                SessionId = staff?.SessionId.ToString(),
                Role = string.IsNullOrWhiteSpace(role) ? null : role,
            },
            WallClockTime = now,
            ScenarioTime = _exerciseClock?.CurrentScenarioTime(exerciseId) ?? facts.StoredScenarioTime ?? now,
            TimeZone = string.IsNullOrWhiteSpace(facts.TimeZone) ? ExerciseDay.UtcZoneId : facts.TimeZone,
            Target = new TelemetryTarget { EntityType = "exercise", EntityId = exerciseId.ToString() },
            Payload = JsonSerializer.Serialize(new ViewedPayload { Posts = listedPosts }),
            EmittedAt = now,
        };
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Signing {AssetCount} media asset(s) for the exercise report failed; the report is served without media URLs.")]
    private partial void LogSigningFailed(Exception exception, int assetCount);

    /// <summary>A persona as the report needs it.</summary>
    private sealed record PersonaLabel(
        Guid Id, string Handle, string DisplayName, bool Verified, Guid? AvatarMediaId, Guid? ImitatesPersonaId);

    /// <summary>An inject item's MSEL reference (<c>null</c> when blank), title, whether it counts as delivered (fired, not deleted), whether it was held in Reserve (not deleted), and when it was fired.</summary>
    private sealed record InjectLabel(string? Ref, string Title, bool Delivered, bool InReserve, DateTimeOffset? FiredAt);

    /// <summary>The inject table, the chart markers, the median and the first-response instants (for the date span).</summary>
    private sealed record InjectSection(
        IReadOnlyList<ReportInjectResponseDto> Responses,
        IReadOnlyList<ReportInjectMarkerDto> Markers,
        double? Median,
        IReadOnlyList<DateTimeOffset> RespondedAt);

    /// <summary>The per-exercise lookups read once per report.</summary>
    private sealed record ReportLookups(
        IReadOnlyDictionary<Guid, PersonaLabel> Personas,
        IReadOnlyDictionary<string, string> Humans,
        IReadOnlyDictionary<Guid, string> StaffRoles,
        IReadOnlyDictionary<Guid, InjectLabel> Injects,
        int SignedInParticipants);

    /// <summary>The post columns the report reads.</summary>
    private sealed record PostRow(
        Guid Id,
        Guid AuthorPersonaId,
        string? Body,
        DateTimeOffset CreatedScenarioTime,
        DateTimeOffset CreatedWallClock,
        string Origin,
        string ActingHumanId,
        string? InjectId,
        Guid? ParentPostId,
        DateTimeOffset? DeletedAt,
        int BaselineLikeCount,
        int BaselineRepostCount,
        int BaselineReplyCount,
        DateTimeOffset? PinnedForAllAt,
        int EditCount,
        DateTimeOffset? LastEditedScenarioTime,
        bool IsSetupContent);

    /// <summary>One media item with its asset and effective poster.</summary>
    private sealed record MediaRow(Guid PostId, int Order, string Alt, MediaAsset Asset, MediaAsset? Poster);

    /// <summary>The opaque XC-004 payload: the listed post count only.</summary>
    private sealed class ViewedPayload
    {
        [JsonPropertyName("posts")]
        public required int Posts { get; init; }
    }
}

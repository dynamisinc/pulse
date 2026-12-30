namespace Pulse.WebApi.Features.Evaluation;

using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Social.Moderation;

/// <summary>The outcome kind of a <see cref="TimelineService"/> read.</summary>
public enum TimelineOutcome
{
    /// <summary>The page was read; the endpoint returns 200 with it.</summary>
    Ok,

    /// <summary>No exercise scope was resolved; the endpoint returns 401 (fail closed).</summary>
    ScopeUnresolved,

    /// <summary>The resolved scope has no exercise row; the endpoint returns the bare 404.</summary>
    NotFound,
}

/// <summary>The result of <see cref="TimelineService.ReadAsync"/>.</summary>
/// <param name="Outcome">Which outcome occurred.</param>
/// <param name="Page">The page; non-null only for <see cref="TimelineOutcome.Ok"/>.</param>
public sealed record TimelineResult(TimelineOutcome Outcome, TimelinePageDto? Page);

/// <summary>
/// The evaluation timeline read model (evaluation-timeline story 05): one page of an exercise's history merged from its
/// server-authored domain tables (posts, takedowns, content publishes, visible revisions, retractions, alerts and fired
/// injects), newest first. Staff world only. It reads <c>TelemetryEvents</c> for one type only: the server-owned
/// <c>post_taken_down</c> (story 07), to name who took a post down. Every other type there is client-writable or carries
/// client-asserted times, so it proves nothing. Scoped lifetime, matching the request's <see cref="PulseDbContext"/>.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (COR-001, XC-001).</b> The exercise comes only from <see cref="IExerciseContext"/>; an unresolved scope
/// fails closed before any read. Every source and lookup table is <see cref="IExerciseScoped"/>, so the central query
/// filter confines it to the exercise; soft-deleted rows of the <see cref="ISoftDeletable"/> sources stay hidden. Deleted
/// outlets are named through <see cref="PulseDbContext.IncludingSoftDeleted{TEntity}"/>, which keeps the exercise scope,
/// and only in standalone reads: composed into another query as a subquery, its <c>IgnoreQueryFilters</c> would switch off
/// the exercise filter of the whole statement (a cross-exercise leak the isolation tests caught). Nothing calls
/// <c>IgnoreQueryFilters</c> directly. The two unscoped tables are bounded explicitly, exactly as
/// <c>PostExportService</c> bounds them: <see cref="Enrollment"/> by the exercise id (and the central filter) and
/// <see cref="StaffUser"/> by the exercise's own tenant (<c>InOrganization</c>). The exercise row itself is read by the
/// resolved id through <see cref="ExerciseFactsReader"/> (which also carries <c>FirstLiveAt</c>), once per read. The
/// <c>before</c> cursor is only a position applied over rows already so confined.
/// </para>
/// <para>
/// <b>Who took a post down (story 07).</b> For the <c>takedown</c> rows on the returned page only, one standalone read of
/// <c>TelemetryEvents</c> (the central exercise filter applies; never composed with <c>IncludingSoftDeleted</c>) fetches
/// the <c>post_taken_down</c> events targeting those posts. An event is used only when its target is the post AND its
/// scenario time equals the post's <c>DeletedAt</c>; the type is refused over HTTP, so such a row is the server's own. Its
/// acting human resolves through the same exercise-and-tenant-bounded lookup as every other name, and its category is
/// taken only when it is in the takedown vocabulary. A takedown with no matching event (one from before story 07, a
/// setup post removed during preparation) keeps a <c>null</c> name and no category. A takedown is a staff action, so it
/// names the human even when the post itself is engine or noise content.
/// </para>
/// <para>
/// <b>Paging.</b> One query per source, bounded by the filters and seeking past the cursor's <c>(scenarioTime,
/// wallClockTime)</c> position, ordered in SQL by scenario time descending then wall clock (null first, then descending),
/// and capped at <c>limit + 1</c>. Only the id is left to order in memory, so the only rows ever re-read whole are exact
/// <c>(scenario, wall)</c> ties: the cursor's own, and a capped source's boundary position. A long clock freeze (every row
/// in one scenario instant, each with its own wall clock) therefore costs one page of rows per poll, not the whole frozen
/// group (Gate 1 W-001). The full key <c>(scenarioTime, wallClockTime (null first), id)</c> is then applied in memory
/// (<see cref="TimelineCursor"/>); SQL GUID ordering is never relied on. Display lookups (names, handles, media counts,
/// first-posted text) run only for the rows returned.
/// </para>
/// <para>
/// <b>Scenario time (COR-053).</b> Each row's scenario time is its stored scenario column, never a wall-clock value. The
/// pre-start rule: with no <c>Exercise.FirstLiveAt</c> every row is <c>preStart</c>; a row with a wall clock is
/// <c>preStart</c> when that wall clock is before <c>FirstLiveAt</c>; a row without one (takedown, retraction, alert) is
/// not (a documented limit).
/// </para>
/// <para>
/// <b>Evaluator notes (evaluator-tools story 02).</b> <c>note</c> rows come from <c>EvaluatorNotes</c> only when the caller
/// may read them (<see cref="EvaluatorNotePolicy.MayRead"/>, decided by the endpoint from the caller's live role); for
/// anyone else the source is never queried, so a controller's page, cursor and <c>q</c> results are exactly those of an
/// exercise with no notes. The source is the plain filtered set (exercise AND not archived), never
/// <c>IncludingSoftDeleted</c>; its author-name match is a subquery over the exercise's live staff enrollments joined to
/// staff users bounded by the exercise's tenant, and its anchor posts are read for the returned page only through the
/// central filter (taken-down posts included, since <c>Post</c> keeps its own <c>DeletedAt</c>).
/// </para>
/// <para>
/// <b>Not emitted.</b> No telemetry: the timeline is polled every 10 s, and a view event per poll would flood the store
/// (story 05, out of scope).
/// </para>
/// </remarks>
public sealed class TimelineService
{
    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ExerciseFactsReader _exerciseFacts;
    private readonly IExerciseClock? _exerciseClock;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request's persistence context.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope, the only source of "which exercise".</param>
    /// <param name="exerciseFacts">The exercise's time zone, tenant and stored scenario time.</param>
    /// <param name="exerciseClock">The live scenario clock, when the host runs one (alert expiry).</param>
    public TimelineService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ExerciseFactsReader exerciseFacts,
        IExerciseClock? exerciseClock = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(exerciseFacts);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _exerciseFacts = exerciseFacts;
        _exerciseClock = exerciseClock;
    }

    /// <summary>Reads one page of the resolved exercise's timeline, without note rows.</summary>
    /// <param name="query">The validated query.</param>
    /// <param name="cancellationToken">The request-aborted token.</param>
    /// <returns>The result the endpoint maps to a status.</returns>
    public Task<TimelineResult> ReadAsync(TimelineQuery query, CancellationToken cancellationToken = default) =>
        ReadAsync(query, includeNotes: false, cancellationToken);

    /// <summary>Reads one page of the resolved exercise's timeline.</summary>
    /// <param name="query">The validated query.</param>
    /// <param name="includeNotes">
    /// Whether the evaluator-note source is merged in: <c>true</c> only when the caller may read notes
    /// (<see cref="EvaluatorNotePolicy.MayRead"/>). When <c>false</c> the notes table is not queried at all.
    /// </param>
    /// <param name="cancellationToken">The request-aborted token.</param>
    /// <returns>The result the endpoint maps to a status.</returns>
    public async Task<TimelineResult> ReadAsync(TimelineQuery query, bool includeNotes, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(query);

        var scope = _exerciseContext.CurrentExerciseId;
        if (scope is null || scope.Value == Guid.Empty)
        {
            return new TimelineResult(TimelineOutcome.ScopeUnresolved, null);
        }

        var exerciseId = scope.Value;
        var facts = await _exerciseFacts.GetAsync(exerciseId, cancellationToken);
        if (facts is null)
        {
            return new TimelineResult(TimelineOutcome.NotFound, null);
        }

        // The server's one durable go-live marker, read with the other facts (one exercise-row read per poll).
        var firstLiveAt = facts.FirstLiveAt;
        var scenarioNow = _exerciseClock?.CurrentScenarioTime(exerciseId) ?? facts.StoredScenarioTime;

        // The outlets whose name matches q, read on their own. IncludingSoftDeleted must never be composed into another
        // query: its IgnoreQueryFilters would switch off the exercise filter of the WHOLE statement, not just the outlets.
        var outletMatch = query.Search is { } search
            ? await _dbContext.IncludingSoftDeleted<Outlet>().AsNoTracking()
                .Where(outlet => outlet.Name.Contains(search))
                .Select(outlet => outlet.Id)
                .ToListAsync(cancellationToken)
            : [];

        // 1. Every source, one bounded query (plus its boundary groups) each.
        var slices = new List<SourceSlice>();
        var notes = includeNotes ? new NoteScope(exerciseId, facts.OrganizationId) : null;
        foreach (var source in Sources(query, scenarioNow, outletMatch, notes))
        {
            slices.Add(await FetchAsync(source, query, cancellationToken));
        }

        // 2. The merge: the full key in memory, strictly after the cursor, never past the shallowest capped source.
        //    Each capped source read everything at or newer than its boundary (scenario, wall) position, so rows at or newer
        //    than the newest boundary are complete across all sources (and there are more than limit of them).
        var horizon = slices
            .Select(slice => slice.Horizon)
            .OfType<TimelineKey>()
            .Order(TimelineCursor.NewestPositionFirst)
            .FirstOrDefault();
        var merged = slices
            .SelectMany(slice => slice.Rows)
            .Select(row => (Key: KeyOf(row), Row: row))
            .Where(entry => query.Before is null || TimelineCursor.Compare(entry.Key, query.Before) > 0)
            .Where(entry => horizon is null || TimelineCursor.ComparePosition(entry.Key, horizon) <= 0)
            .OrderBy(entry => entry.Key, TimelineCursor.NewestFirst)
            .ToList();

        var page = merged.Take(query.Limit).ToList();
        var nextBefore = merged.Count > query.Limit ? TimelineCursor.Encode(page[^1].Key) : null;

        // 3. Display lookups for the returned rows only.
        var rows = page.Select(entry => entry.Row).ToList();
        var lookups = await ReadLookupsAsync(exerciseId, facts.OrganizationId, rows, cancellationToken);

        // An unresolvable stored zone falls back to UTC for the offsets, so the zone NAME sent says UTC too.
        var zoneResolved = ExerciseDay.TryResolveTimeZone(facts.TimeZone, out var zone);

        var items = page.Select(entry => ToDto(entry.Key.Id, entry.Row, lookups, zone, firstLiveAt)).ToList();
        return new TimelineResult(
            TimelineOutcome.Ok,
            new TimelinePageDto
            {
                TimeZone = zoneResolved ? facts.TimeZone.Trim() : ExerciseDay.UtcZoneId,
                Items = items,
                NextBefore = nextBefore,
            });
    }

    /// <summary>
    /// The <c>note</c> row of one note of the resolved exercise, exactly as the timeline lists it (the create response,
    /// evaluator-tools story 02), or <c>null</c> when the scope is unresolved or the note is not a live note of this
    /// exercise.
    /// </summary>
    /// <param name="noteId">The note id.</param>
    /// <param name="cancellationToken">The request-aborted token.</param>
    /// <returns>The row, or <c>null</c>.</returns>
    public async Task<TimelineItemDto?> ReadNoteRowAsync(Guid noteId, CancellationToken cancellationToken = default)
    {
        var scope = _exerciseContext.CurrentExerciseId;
        if (scope is null || scope.Value == Guid.Empty)
        {
            return null;
        }

        var exerciseId = scope.Value;
        var facts = await _exerciseFacts.GetAsync(exerciseId, cancellationToken);
        if (facts is null)
        {
            return null;
        }

        var row = await NoteCandidates(_dbContext.EvaluatorNotes.AsNoTracking().Where(note => note.Id == noteId))
            .FirstOrDefaultAsync(cancellationToken);
        if (row is null)
        {
            return null;
        }

        var lookups = await ReadLookupsAsync(exerciseId, facts.OrganizationId, [row], cancellationToken);
        ExerciseDay.TryResolveTimeZone(facts.TimeZone, out var zone);
        return ToDto(KeyOf(row).Id, row, lookups, zone, facts.FirstLiveAt);
    }

    private static TimelineKey KeyOf(Candidate row) =>
        new(row.ScenarioTime.UtcTicks, row.WallClock?.UtcTicks, TimelineCursor.RowId(row.Kind, row.EntityId));

    /// <summary>The source queries, each already confined by the filters that are not time bounds.</summary>
    private IEnumerable<IQueryable<Candidate>> Sources(
        TimelineQuery query, DateTimeOffset? scenarioNow, List<Guid> outletMatch, NoteScope? noteScope)
    {
        var search = query.Search;
        var posts = _dbContext.Posts.AsNoTracking();
        var items = _dbContext.ContentItems.AsNoTracking();
        var alerts = _dbContext.ChannelAlerts.AsNoTracking();
        var revisions =
            from revision in _dbContext.ContentItemRevisions.AsNoTracking().Where(revision => revision.Visible)
            join item in _dbContext.ContentItems.AsNoTracking() on revision.ContentItemId equals item.Id
            select new { Revision = revision, Item = item };
        var injects = _dbContext.InjectItems.AsNoTracking().Where(item => item.FiredScenarioTime != null);

        if (search is not null)
        {
            var handleSearch = search.TrimStart('@');
            if (handleSearch.Length == 0)
            {
                handleSearch = search;
            }

            // A subquery (never a materialized id list), so a short q matching thousands of personas stays one statement. The
            // outlets (a few per exercise) were read on their own above.
            var personaMatch = _dbContext.Personas
                .Where(persona => persona.DisplayName.Contains(search) || persona.Handle.Contains(handleSearch))
                .Select(persona => persona.Id);
            var edits = _dbContext.PostEdits;

            // A post matches on its current text, its text as first posted, or its author's name or handle.
            posts = posts.Where(post =>
                post.Body.Contains(search)
                || personaMatch.Contains(post.AuthorPersonaId)
                || edits.Any(edit => edit.PostId == post.Id && edit.EditNumber == 1 && edit.PreviousBody.Contains(search)));
            items = items.Where(item => item.Headline.Contains(search) || outletMatch.Contains(item.OutletId));
            revisions = revisions.Where(row =>
                (row.Revision.Note != null && row.Revision.Note.Contains(search))
                || row.Item.Headline.Contains(search)
                || outletMatch.Contains(row.Item.OutletId));

            // The alert actor name is a severity label, so q matches it by severity.
            var severityMatch = TimelineVocabulary.Severities
                .Where(severity => TimelineVocabulary.AlertActorName(severity).Contains(search, StringComparison.OrdinalIgnoreCase))
                .ToArray();
            var unknownSeverityMatch = TimelineVocabulary.AlertActorName(null).Contains(search, StringComparison.OrdinalIgnoreCase);
            var labelled = TimelineVocabulary.Severities;
            alerts = alerts.Where(alert =>
                alert.Headline.Contains(search)
                || severityMatch.Contains(alert.Severity)
                || (unknownSeverityMatch && !labelled.Contains(alert.Severity)));

            // The inject actor name is "Inject" plus the MSEL reference (TimelineVocabulary.InjectActorName), so q matches the
            // whole name ("Inject INJ-123"); a q inside the bare label matches every inject.
            if (!TimelineVocabulary.InjectLabel.Contains(search, StringComparison.OrdinalIgnoreCase))
            {
                var labelPrefix = TimelineVocabulary.InjectLabel + " ";
                injects = injects.Where(item =>
                    item.Title.Contains(search)
                    || (item.ExternalRef != null && (labelPrefix + item.ExternalRef.Trim()).Contains(search)));
            }
        }

        // post / reply: the text as first posted is swapped in for the returned rows (lookups).
        yield return Confine(
            posts.Select(post => new Candidate
            {
                Kind = post.ParentPostId == null ? TimelineVocabulary.KindPost : TimelineVocabulary.KindReply,
                EntityId = post.Id,
                ScenarioTime = post.CreatedScenarioTime,
                WallClock = post.CreatedWallClock,
                StoredOrigin = post.Origin,
                StoredChannel = TimelineVocabulary.ChannelSocial,
                Background = false,
                PersonaId = post.AuthorPersonaId,
                ActingHumanId = post.ActingHumanId,
                Text = post.Body,
                ParentPostId = post.ParentPostId,
                EditCount = post.EditCount,
                TakenDown = post.DeletedAt != null,
                Setup = post.IsSetupContent,
            }),
            query);

        // takedown: Posts.DeletedAt (scenario time only); the "who" and category come from the server's post_taken_down
        // record, read for the returned page only (ReadLookupsAsync, story 07). A setup post's takedown is flagged setup
        // too: a prep removal (PersonaHistoryService) and a real takedown can store the same DeletedAt, so neither is
        // hidden; the label tells the evaluator the post was setup content.
        yield return Confine(
            posts.Where(post => post.DeletedAt != null).Select(post => new Candidate
            {
                Kind = TimelineVocabulary.KindTakedown,
                EntityId = post.Id,
                ScenarioTime = post.DeletedAt!.Value,
                WallClock = null,
                StoredOrigin = post.Origin,
                StoredChannel = TimelineVocabulary.ChannelSocial,
                Background = false,
                PersonaId = post.AuthorPersonaId,
                Text = post.Body,
                EditCount = post.EditCount,
                Setup = post.IsSetupContent,
            }),
            query);

        // content_published: published (or since retracted) items only; drafts and unpublished scheduled items never.
        yield return Confine(
            items
                .Where(item => item.PublishedScenarioTime != null
                    && (item.Status == ChannelVocabulary.StatusPublished || item.Status == ChannelVocabulary.StatusRetracted))
                .Select(item => new Candidate
                {
                    Kind = TimelineVocabulary.KindContentPublished,
                    EntityId = item.Id,
                    ScenarioTime = item.PublishedScenarioTime!.Value,
                    WallClock = item.PublishedWallClock,
                    StoredOrigin = item.Origin,
                    StoredChannel = item.ChannelId,
                    Background = item.Background,
                    OutletId = item.OutletId,
                    ActingHumanId = item.ActingHumanId,
                    Text = item.Headline,
                    ContentItemId = item.Id,
                    Retracted = item.Status == ChannelVocabulary.StatusRetracted,
                }),
            query);

        // content_revised: participant-visible revisions only (silent rewrites are not listed, decision 9).
        yield return Confine(
            revisions.Select(row => new Candidate
            {
                Kind = TimelineVocabulary.KindContentRevised,
                EntityId = row.Revision.Id,
                ScenarioTime = row.Revision.ScenarioTime,
                WallClock = row.Revision.WallClock,
                StoredOrigin = row.Item.Origin,
                StoredChannel = row.Item.ChannelId,
                Background = row.Item.Background,
                OutletId = row.Item.OutletId,
                ActingHumanId = row.Revision.ActingHumanId,
                Text = row.Revision.Note,
                FallbackText = row.Item.Headline,
                ContentItemId = row.Item.Id,
                Retracted = row.Item.Status == ChannelVocabulary.StatusRetracted,
            }),
            query);

        // content_retracted: only while the item is still retracted (the entity keeps no retract/restore history).
        yield return Confine(
            items
                .Where(item => item.Status == ChannelVocabulary.StatusRetracted && item.RetractedScenarioTime != null)
                .Select(item => new Candidate
                {
                    Kind = TimelineVocabulary.KindContentRetracted,
                    EntityId = item.Id,
                    ScenarioTime = item.RetractedScenarioTime!.Value,
                    WallClock = null,
                    StoredOrigin = item.Origin,
                    StoredChannel = item.ChannelId,
                    Background = item.Background,
                    OutletId = item.OutletId,
                    Text = item.Headline,
                    ContentItemId = item.Id,
                }),
            query);

        // alert_issued / alert_cleared / alert_expired (scenario time only).
        yield return Confine(
            alerts.Select(alert => new Candidate
            {
                Kind = TimelineVocabulary.KindAlertIssued,
                EntityId = alert.Id,
                ScenarioTime = alert.IssuedScenarioTime,
                WallClock = null,
                StoredOrigin = alert.Origin,
                StoredChannel = alert.SourceChannel,
                Background = false,
                ActingHumanId = alert.ActingHumanId,
                Text = alert.Headline,
                Severity = alert.Severity,
            }),
            query);

        // alert_cleared: a staff clear. The expiry sweep (AlertService.ExpireDueAsync) also stamps ClearedScenarioTime, AT
        // the expiry instant; that stamp is a lapse and is listed below as alert_expired, so the row (kind and id) stays
        // the same before and after the sweep and a client never holds both.
        yield return Confine(
            alerts.Where(alert => alert.ClearedScenarioTime != null
                && !(alert.ExpiresScenarioTime != null && alert.ClearedScenarioTime == alert.ExpiresScenarioTime))
            .Select(alert => new Candidate
            {
                Kind = TimelineVocabulary.KindAlertCleared,
                EntityId = alert.Id,
                ScenarioTime = alert.ClearedScenarioTime!.Value,
                WallClock = null,
                StoredOrigin = alert.Origin,
                StoredChannel = alert.SourceChannel,
                Background = false,
                Text = alert.Headline,
                Severity = alert.Severity,
            }),
            query);

        // alert_expired: swept (cleared AT its expiry instant), or lapsed and not yet swept (the sweep runs every few
        // seconds; without a scenario clock only the swept ones are known).
        var expired = scenarioNow is { } now
            ? alerts.Where(alert => alert.ExpiresScenarioTime != null
                && (alert.ClearedScenarioTime == alert.ExpiresScenarioTime
                    || (alert.ClearedScenarioTime == null && alert.ExpiresScenarioTime <= now)))
            : alerts.Where(alert => alert.ExpiresScenarioTime != null && alert.ClearedScenarioTime == alert.ExpiresScenarioTime);
        yield return Confine(
            expired.Select(alert => new Candidate
            {
                Kind = TimelineVocabulary.KindAlertExpired,
                EntityId = alert.Id,
                ScenarioTime = alert.ExpiresScenarioTime!.Value,
                WallClock = null,
                StoredOrigin = alert.Origin,
                StoredChannel = alert.SourceChannel,
                Background = false,
                Text = alert.Headline,
                Severity = alert.Severity,
            }),
            query);

        // inject_fired: one row per item that fired, deleted items included (InjectItem has no soft-delete filter).
        yield return Confine(
            injects.Select(item => new Candidate
            {
                Kind = TimelineVocabulary.KindInjectFired,
                EntityId = item.Id,
                ScenarioTime = item.FiredScenarioTime!.Value,

                // The server wall clock of the first release (stamped with FiredScenarioTime, never changed after), so the
                // row's key is stable once fired; else the earliest child post's server wall clock; else null.
                WallClock = item.ReleasedAt
                    ?? item.Posts.Where(child => child.FiredWallClock != null).Min(child => child.FiredWallClock),
                StoredOrigin = ChannelVocabulary.OriginInject,
                StoredChannel = TimelineVocabulary.ChannelSystem,
                Background = false,
                ActingHumanGuid = item.FiredByHumanId,
                Text = item.Title,
                ExternalRef = item.ExternalRef,
            }),
            query);

        // note (evaluator-tools story 02): only for a caller who may read notes. Any origin filter hides notes (the output-only
        // origin is not a filter value, open question 8); the channel filter treats them as system, from / to as their created
        // scenario time, and q matches the body or the author's name.
        if (noteScope is { } scope && query.Origins.Count == 0)
        {
            var notes = _dbContext.EvaluatorNotes.AsNoTracking();
            if (search is not null)
            {
                // The author name as the row resolves it: a live staff enrollment on THIS exercise, joined to a staff user of
                // the exercise's own tenant (ReadHumansAsync's bound), as a subquery.
                var exerciseId = scope.ExerciseId;
                var organizationId = scope.OrganizationId;
                var authorMatch =
                    from assignment in _dbContext.Enrollments.Active().Where(EnrollmentRoles.IsStaffEnrollment)
                    where assignment.ExerciseId == exerciseId
                    join staffUser in _dbContext.StaffUsers.InOrganization(organizationId)
                        on assignment.PersonId equals (Guid?)staffUser.Id
                    where staffUser.DisplayName.Contains(search)
                    select staffUser.Id;
                notes = notes.Where(note => note.Body.Contains(search) || authorMatch.Contains(note.AuthorStaffUserId));
            }

            yield return Confine(NoteCandidates(notes), query);
        }
    }

    /// <summary>The <c>note</c> projection of evaluator notes (the plain filtered set: this exercise, not archived).</summary>
    private static IQueryable<Candidate> NoteCandidates(IQueryable<EvaluatorNote> notes) =>
        notes.Select(note => new Candidate
        {
            Kind = TimelineVocabulary.KindNote,
            EntityId = note.Id,
            ScenarioTime = note.CreatedScenarioTime,
            WallClock = note.CreatedWallClock,
            StoredOrigin = TimelineVocabulary.OriginEvaluator,
            StoredChannel = TimelineVocabulary.ChannelSystem,
            Background = false,
            ActingHumanGuid = note.AuthorStaffUserId,
            Text = note.Body,
            NoteCategory = note.Category,
            NoteAnchorKind = note.AnchorKind,
            NoteAnchorPostId = note.AnchorPostId,
            NoteAnchorScenarioTime = note.AnchorScenarioTime,
        });

    /// <summary>The origin, noise and channel filters, applied in SQL to one source.</summary>
    private static IQueryable<Candidate> Confine(IQueryable<Candidate> source, TimelineQuery query)
    {
        if (!query.IncludeNoise)
        {
            source = source.Where(row => row.StoredOrigin != TimelineVocabulary.OriginNoise && !row.Background);
        }

        if (query.Origins.Count > 0)
        {
            var stored = TimelineVocabulary.StoredOriginsFor(query.Origins);
            var engine = query.Origins.Contains(TimelineVocabulary.OriginEngine);
            var known = TimelineVocabulary.KnownNonEngineStoredOrigins;
            source = source.Where(row => stored.Contains(row.StoredOrigin) || (engine && !known.Contains(row.StoredOrigin)));
        }

        if (query.Channels.Count > 0)
        {
            var selected = query.Channels.ToArray();
            var system = query.Channels.Contains(TimelineVocabulary.ChannelSystem);
            var named = TimelineVocabulary.NamedChannels;
            source = source.Where(row => selected.Contains(row.StoredChannel) || (system && !named.Contains(row.StoredChannel)));
        }

        if (query.From is { } from)
        {
            source = source.Where(row => row.ScenarioTime >= from);
        }

        if (query.To is { } to)
        {
            source = source.Where(row => row.ScenarioTime <= to);
        }

        return source;
    }

    /// <summary>
    /// Reads one source's slice: the cursor's exact <c>(scenario, wall)</c> tie (if any), the newest <c>limit + 1</c> rows
    /// strictly past that position in SQL order, and, when that cap was hit, the whole boundary <c>(scenario, wall)</c> tie.
    /// Never cuts a group that only the id can order.
    /// </summary>
    private static async Task<SourceSlice> FetchAsync(IQueryable<Candidate> source, TimelineQuery query, CancellationToken cancellationToken)
    {
        var rows = new List<Candidate>();
        var older = source;
        if (query.Before is { } before)
        {
            var cursorTime = new DateTimeOffset(before.ScenarioUtcTicks, TimeSpan.Zero);
            DateTimeOffset? cursorWall = before.WallUtcTicks is { } ticks ? new DateTimeOffset(ticks, TimeSpan.Zero) : null;
            rows.AddRange(await AtPosition(source, cursorTime, cursorWall).ToListAsync(cancellationToken));

            // Strictly past the cursor's position: an older instant, or the same instant and a later place in it (null
            // wall clocks come first, so after a null-wall cursor every row with a wall clock follows).
            older = cursorWall is { } wall
                ? source.Where(row => row.ScenarioTime < cursorTime || (row.ScenarioTime == cursorTime && row.WallClock < wall))
                : source.Where(row => row.ScenarioTime < cursorTime || (row.ScenarioTime == cursorTime && row.WallClock != null));
        }

        var take = query.Limit + 1;
        var head = await older
            .OrderByDescending(row => row.ScenarioTime)
            .ThenBy(row => row.WallClock == null ? 0 : 1)
            .ThenByDescending(row => row.WallClock)
            .Take(take)
            .ToListAsync(cancellationToken);
        if (head.Count < take)
        {
            rows.AddRange(head);
            return new SourceSlice(rows, Horizon: null);
        }

        var boundary = head[^1];
        rows.AddRange(head.Where(row => !(row.ScenarioTime == boundary.ScenarioTime && row.WallClock == boundary.WallClock)));
        rows.AddRange(await AtPosition(older, boundary.ScenarioTime, boundary.WallClock).ToListAsync(cancellationToken));
        return new SourceSlice(rows, new TimelineKey(boundary.ScenarioTime.UtcTicks, boundary.WallClock?.UtcTicks, string.Empty));
    }

    /// <summary>The rows at exactly one <c>(scenario, wall)</c> position; a null wall matches only rows without one.</summary>
    private static IQueryable<Candidate> AtPosition(IQueryable<Candidate> source, DateTimeOffset scenario, DateTimeOffset? wall) =>
        wall is { } value
            ? source.Where(row => row.ScenarioTime == scenario && row.WallClock == value)
            : source.Where(row => row.ScenarioTime == scenario && row.WallClock == null);

    private async Task<Lookups> ReadLookupsAsync(Guid exerciseId, Guid organizationId, List<Candidate> rows, CancellationToken cancellationToken)
    {
        // The posts the page's notes are about, through the central filter (a taken-down post still resolves: Post keeps
        // its own DeletedAt). Their authors and first-posted text join the lookups below.
        var anchorIds = rows.Where(row => row.NoteAnchorPostId is not null).Select(row => row.NoteAnchorPostId!.Value).Distinct().ToArray();
        var anchorRows = anchorIds.Length == 0
            ? []
            : await _dbContext.Posts.AsNoTracking()
                .Where(post => anchorIds.Contains(post.Id))
                .Select(post => new AnchorPostRow(post.Id, post.AuthorPersonaId, post.Body, post.EditCount))
                .ToListAsync(cancellationToken);

        var personaIds = rows.Where(row => row.PersonaId is not null).Select(row => row.PersonaId!.Value)
            .Concat(anchorRows.Select(post => post.AuthorPersonaId))
            .Distinct()
            .ToArray();
        var personas = personaIds.Length == 0
            ? new Dictionary<Guid, (string Handle, string DisplayName)>()
            : await _dbContext.Personas.AsNoTracking()
                .Where(persona => personaIds.Contains(persona.Id))
                .Select(persona => new { persona.Id, persona.Handle, persona.DisplayName })
                .ToDictionaryAsync(persona => persona.Id, persona => (persona.Handle, persona.DisplayName), cancellationToken);

        var outletIds = rows.Where(row => row.OutletId is not null).Select(row => row.OutletId!.Value).Distinct().ToArray();
        var outlets = outletIds.Length == 0
            ? new Dictionary<Guid, string>()
            : await _dbContext.IncludingSoftDeleted<Outlet>().AsNoTracking()
                .Where(outlet => outletIds.Contains(outlet.Id))
                .Select(outlet => new { outlet.Id, outlet.Name })
                .ToDictionaryAsync(outlet => outlet.Id, outlet => outlet.Name, cancellationToken);

        var postIds = rows.Where(IsPostRow).Select(row => row.EntityId).Distinct().ToArray();
        var media = postIds.Length == 0
            ? new Dictionary<Guid, int>()
            : await _dbContext.PostMediaItems.AsNoTracking()
                .Where(item => postIds.Contains(item.PostId))
                .GroupBy(item => item.PostId)
                .Select(group => new { PostId = group.Key, Count = group.Count() })
                .ToDictionaryAsync(group => group.PostId, group => group.Count, cancellationToken);

        // The text as first posted: PostEdit #1's PreviousBody (demo-feedback story 19), for edited posts and their takedowns.
        var editedIds = rows.Where(row => row.EditCount > 0).Select(row => row.EntityId)
            .Concat(anchorRows.Where(post => post.EditCount > 0).Select(post => post.Id))
            .Distinct()
            .ToArray();
        var original = editedIds.Length == 0
            ? new Dictionary<Guid, string>()
            : await _dbContext.PostEdits.AsNoTracking()
                .Where(edit => editedIds.Contains(edit.PostId) && edit.EditNumber == 1)
                .Select(edit => new { edit.PostId, edit.PreviousBody })
                .ToDictionaryAsync(edit => edit.PostId, edit => edit.PreviousBody, cancellationToken);

        // A reply names its parent only when the parent resolves INSIDE this exercise.
        var parentIds = rows.Where(row => row.ParentPostId is not null).Select(row => row.ParentPostId!.Value).Distinct().ToArray();
        var parents = parentIds.Length == 0
            ? new HashSet<Guid>()
            : (await _dbContext.Posts.AsNoTracking().Where(post => parentIds.Contains(post.Id)).Select(post => post.Id).ToListAsync(cancellationToken))
                .ToHashSet();

        var publishedIds = rows
            .Where(row => string.Equals(row.Kind, TimelineVocabulary.KindContentPublished, StringComparison.Ordinal))
            .Select(row => row.EntityId)
            .Distinct()
            .ToArray();
        var revisedItems = publishedIds.Length == 0
            ? new HashSet<Guid>()
            : (await _dbContext.ContentItemRevisions.AsNoTracking()
                .Where(revision => revision.Visible && publishedIds.Contains(revision.ContentItemId))
                .Select(revision => revision.ContentItemId)
                .Distinct()
                .ToListAsync(cancellationToken)).ToHashSet();

        // Story 07: the server's takedown records for the takedown rows on this page (who, and why).
        var takedownRows = rows.Where(IsTakedownRow).ToList();
        var takedowns = takedownRows.Count == 0
            ? new Dictionary<Guid, TakedownRecord>()
            : await ReadTakedownRecordsAsync(takedownRows, cancellationToken);

        var humanKeys = rows.Select(HumanKey)
            .Concat(takedowns.Values.Select(record => record.ActingHumanId))
            .OfType<string>()
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToArray();
        var humans = humanKeys.Length == 0
            ? new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
            : await ReadHumansAsync(exerciseId, organizationId, humanKeys, cancellationToken);

        var anchorPosts = new Dictionary<Guid, AnchorPost>();
        foreach (var post in anchorRows)
        {
            var firstPosted = post.EditCount > 0 && original.TryGetValue(post.Id, out var before) ? before : post.Body;
            anchorPosts[post.Id] = new AnchorPost(
                personas.TryGetValue(post.AuthorPersonaId, out var author) ? author.Handle : null,
                TimelineExcerpt.From(firstPosted, EvaluatorNotePolicy.AnchorExcerptMaxLength));
        }

        return new Lookups(personas, outlets, media, original, parents, revisedItems, humans, takedowns, anchorPosts);
    }

    /// <summary>
    /// The <c>post_taken_down</c> records for <paramref name="takedownRows"/>, by post id: one standalone read through the
    /// central exercise filter (never composed with <c>IncludingSoftDeleted</c>), keeping only an event whose target is the
    /// post and whose scenario time equals the row's <c>DeletedAt</c>. Should two match, the earliest written wins.
    /// </summary>
    private async Task<Dictionary<Guid, TakedownRecord>> ReadTakedownRecordsAsync(
        List<Candidate> takedownRows, CancellationToken cancellationToken)
    {
        var deletedAt = new Dictionary<Guid, DateTimeOffset>();
        foreach (var row in takedownRows)
        {
            deletedAt.TryAdd(row.EntityId, row.ScenarioTime);
        }

        var targetIds = deletedAt.Keys.Select(id => id.ToString()).ToArray();
        var events = await TakedownRecordsQuery(_dbContext, targetIds).ToListAsync(cancellationToken);

        var records = new Dictionary<Guid, TakedownRecord>();
        foreach (var evt in events.OrderBy(e => e.WallClockTime).ThenBy(e => e.EventId, StringComparer.Ordinal))
        {
            if (Guid.TryParse(evt.EntityId, out var postId)
                && deletedAt.TryGetValue(postId, out var at)
                && evt.ScenarioTime == at)
            {
                records.TryAdd(
                    postId,
                    new TakedownRecord(
                        string.IsNullOrWhiteSpace(evt.ActingHumanId) ? null : evt.ActingHumanId,
                        TakedownCategoryOf(evt.Payload)));
            }
        }

        return records;
    }

    /// <summary>
    /// The <c>post_taken_down</c> rows targeting <paramref name="targetIds"/>, through the central exercise filter. The event
    /// type is a <c>const</c>, so EF inlines it as the literal <c>N'post_taken_down'</c>; that is what lets SQL Server use the
    /// filtered <c>IX_TelemetryEvents_PostTakenDown</c> index (a parameter would not match its filter). Internal so the
    /// generated SQL can be pinned by a test.
    /// </summary>
    internal static IQueryable<TakedownRecordRow> TakedownRecordsQuery(PulseDbContext dbContext, string[] targetIds) =>
        dbContext.TelemetryEvents
            .AsNoTracking()
            .Where(e => e.EventType == PostTakedownService.TakenDownEventType
                && e.Target != null
                && e.Target.EntityType == PostTakedownService.PostEntityType
                && targetIds.Contains(e.Target.EntityId!))
            .Select(e => new TakedownRecordRow(
                e.Target!.EntityId!,
                e.ScenarioTime,
                e.WallClockTime,
                e.EventId,
                e.Actor.ActingHumanId,
                e.Payload));

    /// <summary>The payload's <c>category</c> when it is one of <see cref="TakedownCategories.All"/>; otherwise <c>null</c>.</summary>
    private static string? TakedownCategoryOf(string? payload)
    {
        if (string.IsNullOrWhiteSpace(payload))
        {
            return null;
        }

        try
        {
            using var json = JsonDocument.Parse(payload);
            return json.RootElement.ValueKind == JsonValueKind.Object
                && json.RootElement.TryGetProperty("category", out var category)
                && category.ValueKind == JsonValueKind.String
                && category.GetString() is { } value
                && TakedownCategories.All.Contains(value, StringComparer.Ordinal)
                ? value
                : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>
    /// The page's humans by acting-human id, bounded as <c>PostExportService</c>'s lookup is: participant accounts by id
    /// and by <c>ActingHumanId</c> (the central filter confines them to the exercise), then the exercise's live STAFF
    /// enrollments joined to staff users bounded by the exercise's own tenant. Only the ids on the page are read; an id
    /// from anywhere else resolves to nothing.
    /// </summary>
    private async Task<Dictionary<string, string>> ReadHumansAsync(
        Guid exerciseId, Guid organizationId, string[] keys, CancellationToken cancellationToken)
    {
        var guids = keys
            .Select(key => Guid.TryParse(key, out var id) ? id : Guid.Empty)
            .Where(id => id != Guid.Empty)
            .Distinct()
            .ToArray();
        var nullableGuids = guids.Select(id => (Guid?)id).ToArray();

        var accounts = await _dbContext.Accounts
            .AsNoTracking()
            .Where(account => guids.Contains(account.Id) || (account.ActingHumanId != null && keys.Contains(account.ActingHumanId)))
            .Select(account => new { account.Id, account.ActingHumanId, account.DisplayName })
            .ToListAsync(cancellationToken);

        var staff = await (
            from assignment in _dbContext.Enrollments.Active().AsNoTracking().Where(EnrollmentRoles.IsStaffEnrollment)
            where assignment.ExerciseId == exerciseId && nullableGuids.Contains(assignment.PersonId)
            join staffUser in _dbContext.StaffUsers.AsNoTracking().InOrganization(organizationId)
                on assignment.PersonId equals (Guid?)staffUser.Id
            select new { staffUser.Id, staffUser.DisplayName }).ToListAsync(cancellationToken);

        var humans = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var account in accounts)
        {
            humans.TryAdd(account.Id.ToString(), account.DisplayName);
            if (!string.IsNullOrWhiteSpace(account.ActingHumanId))
            {
                humans.TryAdd(account.ActingHumanId, account.DisplayName);
            }
        }

        foreach (var member in staff)
        {
            // A staff id wins over an account keyed by the same string (they are distinct GUIDs in practice).
            humans[member.Id.ToString()] = member.DisplayName;
        }

        return humans;
    }

    private static TimelineItemDto ToDto(string id, Candidate row, Lookups lookups, TimeZoneInfo zone, DateTimeOffset? firstLiveAt)
    {
        if (IsNoteRow(row))
        {
            return NoteToDto(id, row, lookups, zone, firstLiveAt);
        }

        var origin = TimelineVocabulary.NormalizeOrigin(row.StoredOrigin);
        var isPost = IsPostRow(row);
        var isPostish = isPost || IsTakedownRow(row);
        var takedown = IsTakedownRow(row) ? lookups.Takedowns.GetValueOrDefault(row.EntityId) : null;

        string? actorName = null;
        string? handle = null;
        if (row.PersonaId is { } personaId && lookups.Personas.TryGetValue(personaId, out var persona))
        {
            actorName = persona.DisplayName;
            handle = persona.Handle;
        }
        else if (row.OutletId is { } outletId)
        {
            actorName = lookups.Outlets.GetValueOrDefault(outletId);
        }
        else if (IsAlertRow(row))
        {
            actorName = TimelineVocabulary.AlertActorName(row.Severity);
        }
        else if (string.Equals(row.Kind, TimelineVocabulary.KindInjectFired, StringComparison.Ordinal))
        {
            actorName = TimelineVocabulary.InjectActorName(row.ExternalRef);
        }

        var text = row.Text;
        if (isPostish && row.EditCount > 0 && lookups.OriginalText.TryGetValue(row.EntityId, out var firstPosted))
        {
            text = firstPosted;
        }

        if (string.IsNullOrWhiteSpace(text))
        {
            text = row.FallbackText;
        }

        return new TimelineItemDto
        {
            Id = id,
            Kind = row.Kind,
            Channel = TimelineVocabulary.NormalizeChannel(row.StoredChannel),
            ScenarioTime = TimeZoneInfo.ConvertTime(row.ScenarioTime, zone).ToString("O", CultureInfo.InvariantCulture),
            WallClockTime = row.WallClock?.ToUniversalTime().ToString("O", CultureInfo.InvariantCulture),
            ActorName = actorName,
            PersonaHandle = handle,
            Origin = origin,
            ActingHumanName = ResolveHuman(row, origin, takedown, lookups),
            TakedownCategory = takedown?.Category,
            Text = TimelineExcerpt.From(text),
            MediaCount = isPost ? lookups.Media.GetValueOrDefault(row.EntityId) : null,
            Flags = new TimelineFlagsDto
            {
                TakenDown = isPost && row.TakenDown,
                Retracted = row.Retracted,
                Edited = isPost && row.EditCount > 0,
                Revised = string.Equals(row.Kind, TimelineVocabulary.KindContentPublished, StringComparison.Ordinal)
                    && lookups.RevisedItems.Contains(row.EntityId),
                Setup = isPostish && row.Setup,
                PreStart = firstLiveAt is not { } live || (row.WallClock is { } wall && wall < live),
            },
            Target = TargetOf(row, isPostish, lookups),
        };
    }

    /// <summary>
    /// A <c>note</c> row (evaluator-tools story 02): channel <c>system</c>, the output-only origin <c>evaluator</c>, the author's
    /// name as <c>actorName</c> (resolved through the exercise-and-tenant-bounded human lookup; <c>null</c> when the author no
    /// longer holds a live staff enrollment here), the body as stored as <c>text</c>, target <c>note</c>, and the
    /// <c>note</c> object. Every flag is false except <c>preStart</c> (story 05's rule).
    /// </summary>
    private static TimelineItemDto NoteToDto(string id, Candidate row, Lookups lookups, TimeZoneInfo zone, DateTimeOffset? firstLiveAt)
    {
        var anchorPost = row.NoteAnchorPostId is { } postId ? lookups.AnchorPosts.GetValueOrDefault(postId) : null;
        var authorKey = HumanKey(row);
        return new TimelineItemDto
        {
            Id = id,
            Kind = TimelineVocabulary.KindNote,
            Channel = TimelineVocabulary.ChannelSystem,
            ScenarioTime = ScenarioText(row.ScenarioTime, zone),
            WallClockTime = row.WallClock?.ToUniversalTime().ToString("O", CultureInfo.InvariantCulture),
            ActorName = authorKey is null ? null : lookups.Humans.GetValueOrDefault(authorKey),
            PersonaHandle = null,
            Origin = TimelineVocabulary.OriginEvaluator,
            ActingHumanName = null,
            Text = NoteField(row.Text, nameof(Candidate.Text)),
            MediaCount = null,
            Flags = new TimelineFlagsDto
            {
                TakenDown = false,
                Retracted = false,
                Edited = false,
                Revised = false,
                Setup = false,
                PreStart = firstLiveAt is not { } live || (row.WallClock is { } wall && wall < live),
            },
            Target = new TimelineTargetDto { Type = TimelineTargetTypes.Note, Id = row.EntityId.ToString("D") },
            Note = new TimelineNoteDto
            {
                Category = NoteField(row.NoteCategory, nameof(Candidate.NoteCategory)),
                Anchor = new TimelineNoteAnchorDto
                {
                    Kind = NoteField(row.NoteAnchorKind, nameof(Candidate.NoteAnchorKind)),
                    ScenarioTime = ScenarioText(NoteField(row.NoteAnchorScenarioTime, nameof(Candidate.NoteAnchorScenarioTime)), zone),

                    // Only a post that resolves in THIS exercise is named (a stored id is never echoed unresolved).
                    PostId = anchorPost is null ? null : row.NoteAnchorPostId!.Value.ToString("D"),
                    PostAuthorHandle = anchorPost?.Handle,
                    PostExcerpt = anchorPost?.Excerpt,
                },
            },
        };
    }

    /// <summary>
    /// A note column the projection always fills (each is NOT NULL in the table). A <c>null</c> here is a projection
    /// bug, so it throws rather than standing in a default that would hide it.
    /// </summary>
    private static string NoteField(string? value, string field) =>
        value ?? throw new InvalidOperationException($"The note projection left {field} empty.");

    /// <inheritdoc cref="NoteField(string, string)"/>
    private static DateTimeOffset NoteField(DateTimeOffset? value, string field) =>
        value ?? throw new InvalidOperationException($"The note projection left {field} empty.");

    private static string ScenarioText(DateTimeOffset scenario, TimeZoneInfo zone) =>
        TimeZoneInfo.ConvertTime(scenario, zone).ToString("O", CultureInfo.InvariantCulture);

    /// <summary>
    /// The human behind the row's ACTION. A takedown is a staff action of its own: it names the acting human of its
    /// matched <c>post_taken_down</c> record (story 07), whatever the post's origin, and nobody without one. A visible
    /// revision is its own action too, so it names the revision's acting human even on an engine- or noise-origin item.
    /// Every other row's action is the content's own (the post, the publish, the alert, the fire), so an engine or noise
    /// origin never names a human.
    /// </summary>
    private static string? ResolveHuman(Candidate row, string origin, TakedownRecord? takedown, Lookups lookups)
    {
        if (IsTakedownRow(row))
        {
            return takedown?.ActingHumanId is { } actingHuman ? lookups.Humans.GetValueOrDefault(actingHuman) : null;
        }

        var ownAction = string.Equals(row.Kind, TimelineVocabulary.KindContentRevised, StringComparison.Ordinal);
        if (!ownAction && origin is TimelineVocabulary.OriginEngine or TimelineVocabulary.OriginNoise)
        {
            return null;
        }

        var key = HumanKey(row);
        return key is null ? null : lookups.Humans.GetValueOrDefault(key);
    }

    private static string? HumanKey(Candidate row)
    {
        var key = row.ActingHumanGuid?.ToString() ?? row.ActingHumanId;
        return string.IsNullOrWhiteSpace(key) ? null : key;
    }

    private static TimelineTargetDto TargetOf(Candidate row, bool isPostish, Lookups lookups)
    {
        if (isPostish)
        {
            return new TimelineTargetDto
            {
                Type = TimelineTargetTypes.Post,
                Id = row.EntityId.ToString("D"),
                ParentId = row.ParentPostId is { } parent && lookups.Parents.Contains(parent) ? parent.ToString("D") : null,
            };
        }

        if (row.ContentItemId is { } itemId)
        {
            return new TimelineTargetDto { Type = TimelineTargetTypes.ContentItem, Id = itemId.ToString("D") };
        }

        return new TimelineTargetDto
        {
            Type = IsAlertRow(row) ? TimelineTargetTypes.Alert : TimelineTargetTypes.InjectItem,
            Id = row.EntityId.ToString("D"),
        };
    }

    private static bool IsPostRow(Candidate row) =>
        row.Kind is TimelineVocabulary.KindPost or TimelineVocabulary.KindReply;

    private static bool IsTakedownRow(Candidate row) =>
        string.Equals(row.Kind, TimelineVocabulary.KindTakedown, StringComparison.Ordinal);

    private static bool IsNoteRow(Candidate row) =>
        string.Equals(row.Kind, TimelineVocabulary.KindNote, StringComparison.Ordinal);

    private static bool IsAlertRow(Candidate row) =>
        row.Kind is TimelineVocabulary.KindAlertIssued or TimelineVocabulary.KindAlertCleared or TimelineVocabulary.KindAlertExpired;

    /// <summary>
    /// One source's rows and, when its <c>limit + 1</c> cap was hit, the <c>(scenario, wall)</c> position past which it read
    /// nothing (a <see cref="TimelineKey"/> with an empty id; compare it with <see cref="TimelineCursor.ComparePosition"/>).
    /// </summary>
    private sealed record SourceSlice(List<Candidate> Rows, TimelineKey? Horizon);

    /// <summary>The display lookups for the returned rows.</summary>
    private sealed record Lookups(
        IReadOnlyDictionary<Guid, (string Handle, string DisplayName)> Personas,
        IReadOnlyDictionary<Guid, string> Outlets,
        IReadOnlyDictionary<Guid, int> Media,
        IReadOnlyDictionary<Guid, string> OriginalText,
        IReadOnlySet<Guid> Parents,
        IReadOnlySet<Guid> RevisedItems,
        IReadOnlyDictionary<string, string> Humans,
        IReadOnlyDictionary<Guid, TakedownRecord> Takedowns,
        IReadOnlyDictionary<Guid, AnchorPost> AnchorPosts);

    /// <summary>The caller may read notes: the exercise and its tenant, for the author-name match.</summary>
    private sealed record NoteScope(Guid ExerciseId, Guid OrganizationId);

    /// <summary>A noted post as read for the page (evaluator-tools story 02).</summary>
    private sealed record AnchorPostRow(Guid Id, Guid AuthorPersonaId, string Body, int EditCount);

    /// <summary>A noted post's display: its author's handle (or <c>null</c>) and its short first-posted excerpt.</summary>
    private sealed record AnchorPost(string? Handle, string Excerpt);

    /// <summary>One <c>post_taken_down</c> row as the timeline reads it (story 07).</summary>
    internal sealed record TakedownRecordRow(
        string EntityId,
        DateTimeOffset ScenarioTime,
        DateTimeOffset WallClockTime,
        string EventId,
        string? ActingHumanId,
        string? Payload);

    /// <summary>A takedown's server record (story 07): who did it (an acting-human id, or <c>null</c>) and the category.</summary>
    private sealed record TakedownRecord(string? ActingHumanId, string? Category);

    /// <summary>
    /// One source row, projected in SQL to the columns every row kind needs. Internal state only (never serialized): the
    /// wire shape is <see cref="TimelineItemDto"/>.
    /// </summary>
    private sealed class Candidate
    {
        public required string Kind { get; init; }

        public Guid EntityId { get; init; }

        public DateTimeOffset ScenarioTime { get; init; }

        public DateTimeOffset? WallClock { get; init; }

        public required string StoredOrigin { get; init; }

        public required string StoredChannel { get; init; }

        /// <remarks>Required: every source assigns it, so the SQL filters over the projection can always translate.</remarks>
        public required bool Background { get; init; }

        public Guid? PersonaId { get; init; }

        public Guid? OutletId { get; init; }

        public string? ActingHumanId { get; init; }

        public Guid? ActingHumanGuid { get; init; }

        public string? Text { get; init; }

        public string? FallbackText { get; init; }

        public Guid? ParentPostId { get; init; }

        public Guid? ContentItemId { get; init; }

        public int EditCount { get; init; }

        public bool TakenDown { get; init; }

        public bool Retracted { get; init; }

        public bool Setup { get; init; }

        public string? Severity { get; init; }

        public string? ExternalRef { get; init; }

        public string? NoteCategory { get; init; }

        public string? NoteAnchorKind { get; init; }

        public Guid? NoteAnchorPostId { get; init; }

        public DateTimeOffset? NoteAnchorScenarioTime { get; init; }
    }
}

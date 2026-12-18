namespace Pulse.WebApi.Features.Weather.Seed;

using System.Globalization;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Read;
using Pulse.WebApi.Features.Weather.Timeline;
using Pulse.WebApi.Features.Weather.Zones;

/// <summary>
/// The scripted-storm sample seed (weather-source story 15, #766; WX-002): <c>POST /api/weather/seed-sample-timeline</c> lays
/// the E6 §3 storm (<see cref="WeatherSampleScript"/>) into the staff session's exercise as SCHEDULED items, so a planner edits
/// rather than authors. Scoped.
/// </summary>
/// <remarks>
/// <para>
/// <b>Only through the funnel.</b> Every item is created with <see cref="IContentPublishService.CreateDraftAsync"/> and then
/// <see cref="IContentPublishService.ScheduleAsync"/>; nothing is published here and no <c>ContentItem</c> is written directly.
/// The zone, when the exercise has none, is created through <see cref="WeatherZoneService.CreateAsync"/>. So validation, the
/// publish gates, revisions and telemetry are the funnel's and the zone service's, with the staff user as the acting human
/// (<c>content_scheduled</c> per item, <c>weather_zone_changed</c> for a created zone); the seed adds no event of its own.
/// Scheduled items go out when the scheduled-publish runner (channels-foundation F05) fires them, or when a controller
/// publishes them; the funnel then raises the alert and makes the <c>@WeatherDesk</c> post from each stored delivery block.
/// </para>
/// <para>
/// <b>Idempotent.</b> Each item carries <c>ExternalSource: pulse-sample</c> and a fixed <c>ExternalRef</c>
/// (<see cref="WeatherSampleScript"/>). An item whose key already exists in the exercise (deleted ones included, as the
/// funnel's unique key counts them) is reported and left exactly as it is, so a second run creates nothing and a planner's
/// edits, unschedules and deletes stand. A run that stopped part way is completed by running it again: a missing item is
/// created, and a draft the earlier run created but never scheduled (still at its creation version) is scheduled. Once any
/// item exists, the start is the one the script was laid out from (the forecast's scheduled instant, else the watch's or the
/// warning's less its offset), whatever the request says. A warning is never written against a deleted, unscheduled or
/// retracted watch (it is left out with a note), and is always scheduled strictly after a still-scheduled watch.
/// </para>
/// <para>
/// <b>Isolation and identity (XC-001, COR-018).</b> The exercise comes only from <see cref="IExerciseContext"/>, the acting human
/// only from the staff session; every read goes through the central filter with the exercise restated. No scope or no staff
/// session is <c>401</c> (fail closed). The role (controller) is the endpoint's filter.
/// </para>
/// <para>
/// <b>StartEx</b> is the request's <c>startScenarioTime</c>, else the exercise's scenario now by the weather site's rule
/// (the native clock, then the stored scenario instant; never the wall clock), truncated to the minute. With neither, the
/// request must name it (<c>400</c>).
/// </para>
/// </remarks>
public sealed partial class WeatherSampleSeedService
{
    /// <summary>The 400 for a malformed <c>startScenarioTime</c>.</summary>
    public const string StartFormatMessage = "startScenarioTime must be an ISO-8601 instant with an offset, for example 2027-01-12T09:00:00-06:00.";

    /// <summary>The 400 when no start was given and the exercise has no scenario time.</summary>
    public const string NoStartMessage =
        "This exercise has no scenario time yet, so give startScenarioTime (the scenario instant the storm script starts at).";

    /// <summary>The 409 when the exercise has no enabled weather outlet.</summary>
    public const string NoOutletMessage =
        "This exercise has no weather outlet. Add The Weather Desk outlet (Outlets, Add defaults for Weather) first.";

    /// <summary>The 409 when no default zone could be created.</summary>
    public const string NoZoneMessage = "The sample's default weather zone could not be created. Add a weather zone and try again.";

    /// <summary>The note naming the warning's empty imagery slot (the story's imagery placeholder).</summary>
    public const string ImageryNote =
        "The warning has an empty imagery slot for the radar image. Attach one in the product editor before it goes out.";

    /// <summary>The note when the weather outlet has no paired persona.</summary>
    public const string UnpairedNote =
        "The weather outlet has no paired @WeatherDesk persona, so the watch and warning will raise their alerts but make no post.";

    /// <summary>The note when an earlier run left the item as an unscheduled draft and this run scheduled it.</summary>
    /// <param name="step">The step.</param>
    /// <returns>The note.</returns>
    public static string StrandedNote(string step) => $"The sample {step} was left as a draft by an earlier run and is now scheduled.";

    /// <summary>The note when the script already exists and a different start was asked for.</summary>
    /// <param name="kept">The kept start (round-trip ISO).</param>
    /// <returns>The note.</returns>
    public static string StartKeptNote(string kept) =>
        $"The sample is already in this exercise, so it keeps the start it was laid out from ({kept}). The requested start was not used.";

    /// <summary>The note when the warning is left out because the watch it upgrades cannot be linked.</summary>
    public const string WarningSkippedNote =
        "The sample warning was not created because the watch it upgrades is deleted, unscheduled or retracted. Schedule the watch "
        + "and run the sample again, or write the warning in the product editor.";

    /// <summary>
    /// The note when the warning is left out because another run created the watch a moment ago and has not scheduled it yet.
    /// </summary>
    public const string InProgressNote =
        "Another run of the sample is in progress, so the warning was not created yet. Run the sample again in a moment to finish it.";

    /// <summary>The note when the warning is not created because its hour has already passed (it would go out expired).</summary>
    public const string WarningTooLateNote =
        "The sample warning was not created because its hour has already passed in scenario time. Going out expired, it would "
        + "retire the watch and raise no alert. Write a new warning in the product editor if the storm still needs one.";

    /// <summary>
    /// The note when a warning draft an earlier run left behind is not scheduled: its effective time is not after the watch, its
    /// times do not read, or it has already expired.
    /// </summary>
    public const string StrandedWarningHeldNote =
        "The sample warning was left as a draft by an earlier run, but it would not go out after the watch while still in force, "
        + "so it was not scheduled. Open it in the product editor, set its effective and expiry times, and schedule it.";

    /// <summary>The note when the watch was moved to or past hour 3, so the warning follows it.</summary>
    /// <param name="warningAt">The warning's instant (round-trip ISO).</param>
    /// <returns>The note.</returns>
    public static string WarningNudgedNote(string warningAt) =>
        $"The watch is scheduled at or after the script's hour 3, so the warning is scheduled an hour after it, at {warningAt}. "
        + "A warning must go out after the watch it upgrades.";

    /// <summary>
    /// The note (W-1) while both the watch and the warning are scheduled: renaming the watch moves its link, and the warning is
    /// then held at publish until it is saved again.
    /// </summary>
    public const string RetitleNote =
        "Keep the watch's headline while both are scheduled. Renaming the watch changes its link, and the warning is then held when "
        + "it is due until you open it and save it again. Keep the warning scheduled after the watch.";

    /// <summary>The step names, in script order.</summary>
    public static readonly IReadOnlyList<string> Steps = ["forecast", "watch", "warning"];

    private const string WeatherDeskSlug = "weather-desk";

    private const int ZoneSlugAttempts = 5;

    /// <summary>The version the funnel gives a new draft (<c>CreateDraftAsync</c>); any later write increments it.</summary>
    private const int CreationVersion = 1;

    private readonly PulseDbContext _db;
    private readonly IExerciseContext _exerciseContext;
    private readonly ICurrentStaffSessionAccessor _staffSession;
    private readonly IContentPublishService _funnel;
    private readonly WeatherZoneService _zones;
    private readonly IExerciseClock _clock;
    private readonly ExerciseFactsReader _exerciseFacts;

    /// <summary>Creates the service.</summary>
    /// <param name="db">The scoped context (reads only; writes go through the funnel and the zone service).</param>
    /// <param name="exerciseContext">The request's resolved exercise (the only scope source).</param>
    /// <param name="staffSession">The staff session: the only source of the acting human.</param>
    /// <param name="funnel">The publish funnel (FC-7).</param>
    /// <param name="zones">The zone service (story 02), for the default zone.</param>
    /// <param name="clock">The native per-exercise scenario clock.</param>
    /// <param name="exerciseFacts">The exercise-row read (the stored scenario instant fallback).</param>
    public WeatherSampleSeedService(
        PulseDbContext db,
        IExerciseContext exerciseContext,
        ICurrentStaffSessionAccessor staffSession,
        IContentPublishService funnel,
        WeatherZoneService zones,
        IExerciseClock clock,
        ExerciseFactsReader exerciseFacts)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(staffSession);
        ArgumentNullException.ThrowIfNull(funnel);
        ArgumentNullException.ThrowIfNull(zones);
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(exerciseFacts);
        _db = db;
        _exerciseContext = exerciseContext;
        _staffSession = staffSession;
        _funnel = funnel;
        _zones = zones;
        _clock = clock;
        _exerciseFacts = exerciseFacts;
    }

    /// <summary>Seeds the scripted storm into the session's exercise (or reports, and completes, what an earlier run seeded).</summary>
    /// <param name="request">The optional body.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The seed result (200), a 400, a 409, or the fail-closed 401.</returns>
    public async Task<WeatherTimelineResult<WeatherSampleSeedDto>> SeedAsync(
        WeatherSampleSeedRequest? request, CancellationToken cancellationToken = default)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return WeatherTimelineResult.Unauthorized<WeatherSampleSeedDto>();
        }

        var staff = await _staffSession.GetCurrentStaffSessionAsync(cancellationToken);
        if (staff is null)
        {
            return WeatherTimelineResult.Unauthorized<WeatherSampleSeedDto>();
        }

        DateTimeOffset? requestedStart = null;
        if (request?.StartScenarioTime is { } requested)
        {
            if (!TryParseIsoInstant(requested, out var parsed))
            {
                return WeatherTimelineResult.Invalid<WeatherSampleSeedDto>(StartFormatMessage);
            }

            requestedStart = parsed;
        }

        var existing = await ExistingAsync(exerciseId, cancellationToken);
        var notes = new List<string>();

        // W-3: once any script item exists, the script keeps the start it was laid out from, so a rerun (with or without a
        // start) never rebuilds the times from a different instant.
        DateTimeOffset start;
        if (Anchor(existing) is { } anchor)
        {
            start = anchor;
            if (requestedStart is { } asked && asked != anchor)
            {
                notes.Add(StartKeptNote(ContentProjector.Iso(anchor)));
            }
        }
        else if (requestedStart is { } asked)
        {
            start = asked;
        }
        else if (await WeatherCandidateLoader.ScenarioNowAsync(_clock, _exerciseFacts, exerciseId, cancellationToken) is { } now)
        {
            start = new DateTimeOffset(now.Ticks - (now.Ticks % TimeSpan.TicksPerMinute), now.Offset);
        }
        else
        {
            return WeatherTimelineResult.Invalid<WeatherSampleSeedDto>(NoStartMessage);
        }

        var refs = new[] { WeatherSampleScript.ForecastRef, WeatherSampleScript.WatchRef, WeatherSampleScript.WarningRef };
        if (refs.All(existing.ContainsKey) && !existing.Values.Any(IsStranded))
        {
            return WeatherTimelineResult.Ok(Result(start, zone: null, [.. refs.Select((key, i) => Found(Steps[i], existing[key]))], notes));
        }

        // The outlet and zone are needed only to create a missing item; finishing a stranded draft needs neither.
        OutletRow? outlet = null;
        ZoneStep? zone = null;
        if (!refs.All(existing.ContainsKey))
        {
            outlet = await OutletAsync(exerciseId, cancellationToken);
            if (outlet is null)
            {
                return WeatherTimelineResult.Conflict<WeatherSampleSeedDto>(NoOutletMessage);
            }

            zone = await DefaultZoneAsync(cancellationToken);
            if (zone.Failure is { } zoneFailure)
            {
                return zoneFailure;
            }
        }

        var (outletId, slug, name) = (outlet?.Id ?? Guid.Empty, zone?.Zone?.Slug ?? string.Empty, zone?.Zone?.Name ?? string.Empty);
        var caller = new ContentCaller { Origin = ChannelVocabulary.OriginController, ActingHumanId = staff.StaffUserId.ToString() };
        var items = new List<WeatherSampleSeedItemDto>(refs.Length);

        var forecast = await EnsureAsync(
            Steps[0], existing, WeatherSampleScript.ForecastRef, () => WeatherSampleScript.Forecast(outletId, slug, name, start), start,
            caller, notes, cancellationToken);
        if (forecast.Failure is { } forecastFailure)
        {
            return forecastFailure;
        }

        items.Add(forecast.Item!);
        var watch = await EnsureAsync(
            Steps[1], existing, WeatherSampleScript.WatchRef, () => WeatherSampleScript.Watch(outletId, slug, name, start),
            start + WeatherSampleScript.WatchAt, caller, notes, cancellationToken);
        if (watch.Failure is { } watchFailure)
        {
            return watchFailure;
        }

        items.Add(watch.Item!);

        // S-3 / Gate 2 M-1: a warning this run would write (missing, or a stranded draft) needs a watch that is scheduled or
        // published (story 01, amended by story 15). When the planner deleted, unscheduled or retracted the watch, the warning
        // is left out (or left as the draft it is) with a note, never a raw 409. An existing warning is left alone.
        var watchItem = watch.Item!;
        var watchLinkable = !watchItem.Deleted
            && (watchItem.Status == ChannelVocabulary.StatusScheduled || watchItem.Status == ChannelVocabulary.StatusPublished);
        existing.TryGetValue(WeatherSampleScript.WarningRef, out var storedWarning);
        var warningPending = storedWarning is null || IsStranded(storedWarning);
        if (!warningPending)
        {
            items.Add(Found(Steps[2], storedWarning!));
        }
        else if (!watchLinkable)
        {
            // A watch another run created a moment ago and has not scheduled yet is not the planner's doing: say so.
            notes.Add(watch.InProgress ? InProgressNote : WarningSkippedNote);
            if (storedWarning is not null)
            {
                items.Add(Found(Steps[2], storedWarning));
            }
        }
        else
        {
            var plan = await PlanWarningAsync(storedWarning, start, watchItem, watch.ScheduledAt, exerciseId, cancellationToken);
            if (plan.SkipNote is { } skipNote)
            {
                notes.Add(skipNote);
                if (storedWarning is not null)
                {
                    items.Add(Found(Steps[2], storedWarning));
                }
            }
            else
            {
                var warning = await EnsureAsync(
                    Steps[2],
                    existing,
                    WeatherSampleScript.WarningRef,
                    () => WeatherSampleScript.Warning(outletId, slug, name, plan.At, Guid.Parse(watchItem.Id)),
                    plan.At,
                    caller,
                    notes,
                    cancellationToken);
                if (warning.Failure is { } warningFailure)
                {
                    return warningFailure;
                }

                items.Add(warning.Item!);
                if (warning.Item!.Created)
                {
                    notes.Add(ImageryNote);
                }

                // Both notes describe what this run did to the warning's schedule, so neither is added for a warning it did
                // not write (one a concurrent run created first).
                if (warning.Touched && plan.Nudged)
                {
                    notes.Add(WarningNudgedNote(ContentProjector.Iso(plan.At)));
                }

                if (warning.Touched && watchItem.Status == ChannelVocabulary.StatusScheduled)
                {
                    notes.Add(RetitleNote);
                }
            }
        }

        if (outlet is { PairedPersonaId: null } && items.Any(item => item.Created))
        {
            notes.Add(UnpairedNote);
        }

        return WeatherTimelineResult.Ok(Result(
            start,
            zone?.Zone is { } used ? new WeatherSampleSeedZoneDto { Slug = used.Slug, Name = used.Name, Created = zone.Created } : null,
            items,
            notes));
    }

    /// <summary>
    /// Creates one script item as a draft and schedules it at <paramref name="at"/>, through the funnel; or reports the item an
    /// earlier run made, untouched, except a draft that run left behind before it could schedule it (W-2: never scheduled and
    /// never edited, still at its creation version), which is scheduled now. A concurrent run that took the key first is read
    /// back as existing. <paramref name="build"/> is called only when the item has to be created.
    /// </summary>
    private async Task<Step> EnsureAsync(
        string step,
        Dictionary<string, Existing> existing,
        string key,
        Func<ContentWriteRequest> build,
        DateTimeOffset at,
        ContentCaller caller,
        List<string> notes,
        CancellationToken cancellationToken)
    {
        if (existing.TryGetValue(key, out var found))
        {
            if (!IsStranded(found))
            {
                return new Step(Found(step, found), null, found.ScheduledScenarioTime, Touched: false, InProgress: false);
            }

            var finished = await _funnel.ScheduleAsync(found.Id, ContentProjector.Iso(at), options: null, caller, cancellationToken);
            if (finished.Outcome != ContentPublishOutcome.Ok)
            {
                return Failed(
                    $"The sample {step} was left as a draft by an earlier run and could not be scheduled: {string.Join(" ", finished.Errors)}");
            }

            notes.Add(StrandedNote(step));
            return new Step(
                Found(step, found) with
                {
                    Status = finished.Item?.Status ?? ChannelVocabulary.StatusScheduled,
                    ScheduledScenarioTime = ContentProjector.Iso(at),
                },
                null,
                at,
                Touched: true,
                InProgress: false);
        }

        var request = build();
        var draft = await _funnel.CreateDraftAsync(request, caller, cancellationToken);
        if (draft.Outcome != ContentPublishOutcome.Ok || draft.Item is null)
        {
            if ((await ExistingAsync(_exerciseContext.CurrentExerciseId!.Value, cancellationToken)).TryGetValue(key, out var raced))
            {
                return new Step(Found(step, raced), null, raced.ScheduledScenarioTime, Touched: false, InProgress: IsStranded(raced));
            }

            return Failed($"The sample {step} could not be created: {string.Join(" ", draft.Errors)}");
        }

        var id = Guid.Parse(draft.Item.Id);
        var scheduled = await _funnel.ScheduleAsync(id, ContentProjector.Iso(at), options: null, caller, cancellationToken);
        if (scheduled.Outcome != ContentPublishOutcome.Ok)
        {
            return Failed($"The sample {step} was created as a draft but could not be scheduled: {string.Join(" ", scheduled.Errors)}");
        }

        return new Step(
            new WeatherSampleSeedItemDto
            {
                Step = step,
                Id = id.ToString(),
                ExternalRef = key,
                Kind = request.Kind,
                Status = scheduled.Item?.Status ?? ChannelVocabulary.StatusScheduled,
                ScheduledScenarioTime = ContentProjector.Iso(at),
                Created = true,
                Deleted = false,
            },
            null,
            at,
            Touched: true,
            InProgress: false);

        static Step Failed(string message) =>
            new(null, WeatherTimelineResult.Conflict<WeatherSampleSeedDto>(message), null, Touched: false, InProgress: false);
    }

    /// <summary>
    /// When the warning this run is about to write goes out, or why it must not (Gate 2 CR-1). A missing warning is scheduled at
    /// StartEx + 3h, or one hour after a still-scheduled watch at or past that (the W-1 tie rule: the runner goes in scheduled
    /// order, ties in id order), and is built effective from that instant, so it is in force when it publishes. A stranded
    /// draft keeps the times it was written with: it is scheduled at its stored <c>effectiveScenarioTime</c>, and is left as a
    /// draft when that is not after a still-scheduled watch or not before its own expiry. Either is skipped when its expiry is
    /// at or before scenario now: a warning that goes out expired raises no alert and makes no post (story 04's stale guard)
    /// but still retires the watch, clearing its alert with nothing in its place.
    /// </summary>
    private async Task<WarningPlan> PlanWarningAsync(
        Existing? stranded,
        DateTimeOffset start,
        WeatherSampleSeedItemDto watch,
        DateTimeOffset? watchAt,
        Guid exerciseId,
        CancellationToken cancellationToken)
    {
        var watchScheduledAt = watch.Status == ChannelVocabulary.StatusScheduled ? watchAt : null;
        DateTimeOffset at;
        DateTimeOffset expires;
        var nudged = false;
        if (stranded is null)
        {
            at = start + WeatherSampleScript.WarningAt;
            if (watchScheduledAt is { } late && late >= at)
            {
                at = late + (WeatherSampleScript.WarningAt - WeatherSampleScript.WatchAt);
                nudged = true;
            }

            expires = at + WeatherSampleScript.WarningValidity;
        }
        else
        {
            var json = await _db.ContentItems
                .AsNoTracking()
                .Where(item => item.Id == stranded.Id && item.ExerciseId == exerciseId)
                .Select(item => item.PayloadJson)
                .FirstOrDefaultAsync(cancellationToken);
            if (json is null
                || WeatherKindSupport.TryParseObject(json) is not { } stored
                || WeatherPayloadReader.ReadProduct(stored, fromStore: true, []) is not { } product
                || !WeatherSiteResolver.TryInstant(product.EffectiveScenarioTime, out at)
                || !WeatherSiteResolver.TryInstant(product.ExpiresScenarioTime, out expires)
                || at >= expires
                || (watchScheduledAt is { } watchTime && watchTime >= at))
            {
                return new WarningPlan(default, false, StrandedWarningHeldNote);
            }
        }

        if (await WeatherCandidateLoader.ScenarioNowAsync(_clock, _exerciseFacts, exerciseId, cancellationToken) is { } now
            && expires <= now)
        {
            return new WarningPlan(default, false, stranded is null ? WarningTooLateNote : StrandedWarningHeldNote);
        }

        return new WarningPlan(at, nudged, null);
    }

    /// <summary>
    /// The start an earlier run laid the script out from (W-3): the forecast's scheduled instant, else the watch's less two
    /// hours, else the warning's less three; null when no script item carries a scheduled instant.
    /// </summary>
    private static DateTimeOffset? Anchor(Dictionary<string, Existing> existing)
    {
        if (existing.TryGetValue(WeatherSampleScript.ForecastRef, out var forecast) && forecast.ScheduledScenarioTime is { } forecastAt)
        {
            return forecastAt;
        }

        if (existing.TryGetValue(WeatherSampleScript.WatchRef, out var watch) && watch.ScheduledScenarioTime is { } watchAt)
        {
            return watchAt - WeatherSampleScript.WatchAt;
        }

        return existing.TryGetValue(WeatherSampleScript.WarningRef, out var warning) && warning.ScheduledScenarioTime is { } warningAt
            ? warningAt - WeatherSampleScript.WarningAt
            : null;
    }

    /// <summary>
    /// A draft an earlier run created but never got to schedule (W-2): live, a draft, no scheduled instant, and still at the
    /// funnel's creation version, so no one has edited, scheduled or unscheduled it since.
    /// </summary>
    private static bool IsStranded(Existing row) =>
        !row.Deleted
        && row.Status == ChannelVocabulary.StatusDraft
        && row.ScheduledScenarioTime is null
        && row.Version == CreationVersion;

    /// <summary>The script items already in the exercise, by <c>ExternalRef</c>, deleted ones included.</summary>
    private async Task<Dictionary<string, Existing>> ExistingAsync(Guid exerciseId, CancellationToken cancellationToken)
    {
        string[] refs = [WeatherSampleScript.ForecastRef, WeatherSampleScript.WatchRef, WeatherSampleScript.WarningRef];
        var rows = await _db.IncludingSoftDeleted<ContentItem>()
            .AsNoTracking()
            .Where(item => item.ExerciseId == exerciseId
                && item.ExternalSource == WeatherSampleScript.ExternalSource
                && item.ExternalRef != null
                && refs.Contains(item.ExternalRef))
            .Select(item => new Existing(
                item.Id, item.ExternalRef!, item.Kind, item.Status, item.ScheduledScenarioTime, item.DeletedAt != null, item.Version))
            .ToListAsync(cancellationToken);
        return rows.ToDictionary(row => row.ExternalRef, StringComparer.Ordinal);
    }

    /// <summary>The exercise's enabled weather outlet: <c>weather-desk</c> when present, else the first in display order.</summary>
    private async Task<OutletRow?> OutletAsync(Guid exerciseId, CancellationToken cancellationToken)
    {
        var outlets = await _db.Outlets
            .AsNoTracking()
            .Where(outlet => outlet.ExerciseId == exerciseId && outlet.ChannelId == ChannelVocabulary.Weather && outlet.Enabled)
            .Select(outlet => new OutletRow(outlet.Id, outlet.Slug, outlet.SortOrder, outlet.PairedPersonaId))
            .ToListAsync(cancellationToken);
        return outlets
            .OrderBy(outlet => outlet.Slug == WeatherDeskSlug ? 0 : 1)
            .ThenBy(outlet => outlet.SortOrder)
            .ThenBy(outlet => outlet.Slug, StringComparer.Ordinal)
            .FirstOrDefault();
    }

    /// <summary>
    /// The exercise's default zone (story 02's normalized default), or, when it has no live zone, a new one created through
    /// the zone service (the first zone is always the default). A slug held by a deleted zone is skipped for the next one.
    /// </summary>
    private async Task<ZoneStep> DefaultZoneAsync(CancellationToken cancellationToken)
    {
        if (await CurrentDefaultAsync(cancellationToken) is { } current)
        {
            return current;
        }

        for (var attempt = 1; attempt <= ZoneSlugAttempts; attempt++)
        {
            var slug = attempt == 1 ? WeatherSampleScript.DefaultZoneSlug : $"{WeatherSampleScript.DefaultZoneSlug}-{attempt}";
            var created = await _zones.CreateAsync(
                new WeatherZoneWriteRequest
                {
                    Slug = slug,
                    Name = WeatherSampleScript.DefaultZoneName,
                    Kind = WeatherSampleScript.DefaultZoneKind,
                    IsDefault = true,
                },
                cancellationToken);
            if (created.Outcome == WeatherZoneOutcome.Created && created.Value is { } zone)
            {
                return new ZoneStep(zone, Created: true, null);
            }

            if (created.Outcome == WeatherZoneOutcome.ScopeUnresolved)
            {
                return new ZoneStep(null, false, WeatherTimelineResult.Unauthorized<WeatherSampleSeedDto>());
            }

            // A concurrent writer may have made a zone meanwhile: use the default it left.
            if (await CurrentDefaultAsync(cancellationToken) is { } raced)
            {
                return raced;
            }
        }

        return new ZoneStep(null, false, WeatherTimelineResult.Conflict<WeatherSampleSeedDto>(NoZoneMessage));
    }

    private async Task<ZoneStep?> CurrentDefaultAsync(CancellationToken cancellationToken)
    {
        var list = await _zones.ListStaffAsync(cancellationToken);
        if (list.Outcome != WeatherZoneOutcome.Ok || list.Value is null)
        {
            return new ZoneStep(null, false, WeatherTimelineResult.Unauthorized<WeatherSampleSeedDto>());
        }

        var zones = list.Value.Zones;
        var zone = zones.FirstOrDefault(candidate => candidate.IsDefault) ?? (zones.Count > 0 ? zones[0] : null);
        return zone is null ? null : new ZoneStep(zone, Created: false, null);
    }

    private static WeatherSampleSeedItemDto Found(string step, Existing row) => new()
    {
        Step = step,
        Id = row.Id.ToString(),
        ExternalRef = row.ExternalRef,
        Kind = row.Kind,
        Status = row.Status,
        ScheduledScenarioTime = row.ScheduledScenarioTime is { } at ? ContentProjector.Iso(at) : null,
        Created = false,
        Deleted = row.Deleted,
    };

    private static WeatherSampleSeedDto Result(
        DateTimeOffset start, WeatherSampleSeedZoneDto? zone, IReadOnlyList<WeatherSampleSeedItemDto> items, IReadOnlyList<string> notes) =>
        new()
        {
            StartScenarioTime = ContentProjector.Iso(start),
            Zone = zone,
            Items = items,
            CreatedCount = items.Count(item => item.Created),
            Notes = notes,
        };

    /// <summary>The funnel's own instant rule: ISO-8601 with an explicit offset or <c>Z</c>.</summary>
    private static bool TryParseIsoInstant(string value, out DateTimeOffset instant)
    {
        instant = default;
        return IsoInstant().IsMatch(value)
            && DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out instant);
    }

    [GeneratedRegex(
        @"\A[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,7})?)?(Z|[+-][0-9]{2}:[0-9]{2})\z",
        RegexOptions.CultureInvariant)]
    private static partial Regex IsoInstant();

    private sealed record Existing(
        Guid Id, string ExternalRef, string Kind, string Status, DateTimeOffset? ScheduledScenarioTime, bool Deleted, int Version);

    /// <summary>The warning's schedule (and whether it was moved after a late watch), or the note saying why it is skipped.</summary>
    private sealed record WarningPlan(DateTimeOffset At, bool Nudged, string? SkipNote);

    private sealed record OutletRow(Guid Id, string Slug, int SortOrder, Guid? PairedPersonaId);

    /// <summary>
    /// One step's outcome: the reported item, or the failure; its scheduled instant; whether this run wrote it; and whether a
    /// concurrent run created it a moment ago and has not scheduled it yet (the lost race).
    /// </summary>
    private sealed record Step(
        WeatherSampleSeedItemDto? Item,
        WeatherTimelineResult<WeatherSampleSeedDto>? Failure,
        DateTimeOffset? ScheduledAt,
        bool Touched,
        bool InProgress);

    private sealed record ZoneStep(WeatherZoneStaffDto? Zone, bool Created, WeatherTimelineResult<WeatherSampleSeedDto>? Failure);
}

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
/// edits, unschedules and deletes stand. A run that stopped part way is completed by running it again.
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

    /// <summary>The step names, in script order.</summary>
    public static readonly IReadOnlyList<string> Steps = ["forecast", "watch", "warning"];

    private const string WeatherDeskSlug = "weather-desk";

    private const int ZoneSlugAttempts = 5;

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

    /// <summary>Seeds the scripted storm into the session's exercise (or reports what an earlier run seeded).</summary>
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

        DateTimeOffset start;
        if (request?.StartScenarioTime is { } requested)
        {
            if (!TryParseIsoInstant(requested, out start))
            {
                return WeatherTimelineResult.Invalid<WeatherSampleSeedDto>(StartFormatMessage);
            }
        }
        else if (await WeatherCandidateLoader.ScenarioNowAsync(_clock, _exerciseFacts, exerciseId, cancellationToken) is { } now)
        {
            start = new DateTimeOffset(now.Ticks - (now.Ticks % TimeSpan.TicksPerMinute), now.Offset);
        }
        else
        {
            return WeatherTimelineResult.Invalid<WeatherSampleSeedDto>(NoStartMessage);
        }

        var existing = await ExistingAsync(exerciseId, cancellationToken);
        var refs = new[] { WeatherSampleScript.ForecastRef, WeatherSampleScript.WatchRef, WeatherSampleScript.WarningRef };
        if (refs.All(existing.ContainsKey))
        {
            return WeatherTimelineResult.Ok(Result(start, zone: null, [.. refs.Select((key, i) => Found(Steps[i], existing[key]))], []));
        }

        var outlet = await OutletAsync(exerciseId, cancellationToken);
        if (outlet is null)
        {
            return WeatherTimelineResult.Conflict<WeatherSampleSeedDto>(NoOutletMessage);
        }

        var zone = await DefaultZoneAsync(cancellationToken);
        if (zone.Failure is { } zoneFailure)
        {
            return zoneFailure;
        }

        var (slug, name) = (zone.Zone!.Slug, zone.Zone.Name);
        var caller = new ContentCaller { Origin = ChannelVocabulary.OriginController, ActingHumanId = staff.StaffUserId.ToString() };
        var items = new List<WeatherSampleSeedItemDto>(refs.Length);

        var forecast = await EnsureAsync(
            Steps[0], existing, WeatherSampleScript.Forecast(outlet.Id, slug, name, start), start, caller, cancellationToken);
        if (forecast.Failure is { } forecastFailure)
        {
            return forecastFailure;
        }

        items.Add(forecast.Item!);
        var watch = await EnsureAsync(
            Steps[1], existing, WeatherSampleScript.Watch(outlet.Id, slug, name, start), start + WeatherSampleScript.WatchAt, caller,
            cancellationToken);
        if (watch.Failure is { } watchFailure)
        {
            return watchFailure;
        }

        items.Add(watch.Item!);
        var warning = await EnsureAsync(
            Steps[2],
            existing,
            WeatherSampleScript.Warning(outlet.Id, slug, name, start, Guid.Parse(watch.Item!.Id)),
            start + WeatherSampleScript.WarningAt,
            caller,
            cancellationToken);
        if (warning.Failure is { } warningFailure)
        {
            return warningFailure;
        }

        items.Add(warning.Item!);

        var notes = new List<string>();
        if (warning.Item!.Created)
        {
            notes.Add(ImageryNote);
        }

        if (outlet.PairedPersonaId is null && items.Any(item => item.Created))
        {
            notes.Add(UnpairedNote);
        }

        return WeatherTimelineResult.Ok(Result(
            start,
            new WeatherSampleSeedZoneDto { Slug = slug, Name = name, Created = zone.Created },
            items,
            notes));
    }

    /// <summary>
    /// Creates one script item as a draft and schedules it at <paramref name="at"/>, through the funnel; or reports the item an
    /// earlier run made, untouched. A concurrent run that took the key first is read back as existing.
    /// </summary>
    private async Task<Step> EnsureAsync(
        string step,
        Dictionary<string, Existing> existing,
        ContentWriteRequest request,
        DateTimeOffset at,
        ContentCaller caller,
        CancellationToken cancellationToken)
    {
        var key = request.ExternalRef!;
        if (existing.TryGetValue(key, out var found))
        {
            return new Step(Found(step, found), null);
        }

        var draft = await _funnel.CreateDraftAsync(request, caller, cancellationToken);
        if (draft.Outcome != ContentPublishOutcome.Ok || draft.Item is null)
        {
            if ((await ExistingAsync(_exerciseContext.CurrentExerciseId!.Value, cancellationToken)).TryGetValue(key, out var raced))
            {
                return new Step(Found(step, raced), null);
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
            null);

        static Step Failed(string message) => new(null, WeatherTimelineResult.Conflict<WeatherSampleSeedDto>(message));
    }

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
                item.Id, item.ExternalRef!, item.Kind, item.Status, item.ScheduledScenarioTime, item.DeletedAt != null))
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
        Guid Id, string ExternalRef, string Kind, string Status, DateTimeOffset? ScheduledScenarioTime, bool Deleted);

    private sealed record OutletRow(Guid Id, string Slug, int SortOrder, Guid? PairedPersonaId);

    private sealed record Step(WeatherSampleSeedItemDto? Item, WeatherTimelineResult<WeatherSampleSeedDto>? Failure);

    private sealed record ZoneStep(WeatherZoneStaffDto? Zone, bool Created, WeatherTimelineResult<WeatherSampleSeedDto>? Failure);
}

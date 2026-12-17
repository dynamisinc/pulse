namespace Pulse.WebApi.Tests.Features.Weather.Read;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Read;
using Pulse.WebApi.Features.Weather.Zones;
using Pulse.WebApi.Tests.Features.EngineRuntime.Clock;
using Pulse.WebApi.Tests.Features.Identity.DayWord;
using Pulse.WebApi.Tests.Features.Identity.Staff;

/// <summary>
/// Weather story 03 harness (no Docker): one in-memory <see cref="PulseDbContext"/> store shared by every exercise, with the
/// REAL central exercise + soft-delete filter and write guard, so a cross-exercise read misses exactly as on SQL Server. Each
/// <see cref="Service"/> call builds <see cref="WeatherReadService"/> the way a request scope would (fresh scoped context, the
/// REAL weather kind descriptors and foundation projector, a stub clock). Seeded rows carry recognizable staff-only sentinels.
/// HTTP, the channel gate and the query count are proved on real SQL by <c>WeatherReadSqlTests</c>.
/// </summary>
internal sealed class WeatherReadHarness : IDisposable
{
    public const string OutletSlug = "weather-desk";

    private readonly string _dbName = $"weather-read-{Guid.NewGuid():N}";
    private readonly List<IDisposable> _disposables = [];

    /// <summary>A fresh exercise with a Weather Desk outlet (no zones), optionally storing a scenario instant.</summary>
    public Guid NewExercise(DateTimeOffset? storedScenarioTime = null)
    {
        var exerciseId = Guid.NewGuid();
        using var db = Db(exerciseId);
        db.Exercises.Add(new Exercise
        {
            OrganizationId = Organization.DefaultOrganizationId,
            Id = exerciseId,
            Name = "Kestrel County storm",
            TimeZone = "America/Chicago",
            Status = "live",
            CurrentScenarioTime = storedScenarioTime,
        });
        db.Outlets.Add(WeatherReadRows.Outlet(exerciseId, OutletSlug));
        db.SaveChanges();
        return exerciseId;
    }

    /// <summary>A context outside any request, scoped to <paramref name="exerciseId"/> (null = unscoped).</summary>
    public PulseDbContext Db(Guid? exerciseId) =>
        new(
            new DbContextOptionsBuilder<PulseDbContext>().UseInMemoryDatabase(_dbName).Options,
            new ExerciseContext { CurrentExerciseId = exerciseId });

    /// <summary>The service as one request in <paramref name="exerciseId"/> would get it, with the clock at <paramref name="now"/>.</summary>
    public WeatherReadService Service(
        Guid? exerciseId, DateTimeOffset? now, IContentKindDescriptor[]? descriptors = null, ILogger<WeatherReadService>? logger = null)
    {
        var db = Db(exerciseId);
        _disposables.Add(db);
        return WeatherReadRows.Service(db, exerciseId, new StubExerciseClock(now), descriptors, logger);
    }

    public Outlet AddOutlet(Guid exerciseId, string slug, bool enabled = true, string channelId = ChannelVocabulary.Weather)
    {
        var outlet = WeatherReadRows.Outlet(exerciseId, slug, channelId);
        outlet.Enabled = enabled;
        using var db = Db(exerciseId);
        db.Outlets.Add(outlet);
        db.SaveChanges();
        return outlet;
    }

    public WeatherZone AddZone(Guid exerciseId, string slug, int sortOrder = 1, bool isDefault = false, bool deleted = false)
    {
        var zone = WeatherReadRows.Zone(exerciseId, slug, sortOrder, isDefault, deleted);
        using var db = Db(exerciseId);
        db.WeatherZones.Add(zone);
        db.SaveChanges();
        return zone;
    }

    /// <summary>Seeds one weather item under the exercise's Weather Desk outlet (or <paramref name="outlet"/>).</summary>
    public ContentItem AddItem(
        Guid exerciseId,
        string kind,
        JsonObject payload,
        string slug,
        DateTimeOffset published,
        string status = ChannelVocabulary.StatusPublished,
        bool deleted = false,
        string? headline = null,
        Outlet? outlet = null,
        Action<ContentItem>? configure = null)
    {
        using var db = Db(exerciseId);
        var outletId = outlet?.Id ?? db.Outlets.Single(o => o.Slug == OutletSlug).Id;
        var item = WeatherReadRows.Item(exerciseId, outletId, kind, payload, slug, published, status, deleted, headline);
        configure?.Invoke(item);
        db.ContentItems.Add(item);
        db.SaveChanges();
        return item;
    }

    public int TelemetryCount(Guid exerciseId)
    {
        using var db = Db(exerciseId);
        return db.TelemetryEvents.Count();
    }

    public void Dispose()
    {
        foreach (var disposable in _disposables)
        {
            disposable.Dispose();
        }
    }
}

/// <summary>Row builders and the service factory shared by the in-memory and the real-SQL suites.</summary>
internal static class WeatherReadRows
{
    /// <summary>The scenario anchor every test schedules around (COR-053), far from the wall clock.</summary>
    public static readonly DateTimeOffset T0 = new(2026, 12, 2, 14, 0, 0, TimeSpan.Zero);

    /// <summary>A wall-clock instant planted in the staff-only columns; it must never reach the wire.</summary>
    public static readonly DateTimeOffset PlantedWallClock = new(2031, 1, 7, 9, 41, 0, TimeSpan.Zero);

    public const string Sentinel = "SENTINEL";

    public static WeatherReadService Service(
        PulseDbContext db, Guid? exerciseId, IExerciseClock clock, IContentKindDescriptor[]? kinds = null, ILogger<WeatherReadService>? logger = null)
    {
        var context = new ExerciseContext { CurrentExerciseId = exerciseId };
        var descriptors = kinds ?? [new WeatherProductDescriptor(), new ForecastDescriptor()];
        var zones = new WeatherZoneService(
            db,
            context,
            new StubCurrentStaffSessionAccessor(null),
            clock,
            new ExerciseFactsReader(db),
            descriptors,
            new ManualTimeProvider(PlantedWallClock),
            NullLogger<WeatherZoneService>.Instance);
        return new WeatherReadService(
            db,
            context,
            zones,
            new ParticipantContentProjector(db, descriptors),
            descriptors,
            clock,
            new ExerciseFactsReader(db),
            logger ?? NullLogger<WeatherReadService>.Instance);
    }

    public static Outlet Outlet(Guid exerciseId, string slug, string channelId = ChannelVocabulary.Weather) => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = exerciseId,
        ChannelId = channelId,
        Slug = slug,
        Name = "The Weather Desk",
        SkinKey = "weather-desk",
        Enabled = true,
        SortOrder = 1,
        Version = 1,
    };

    public static WeatherZone Zone(Guid exerciseId, string slug, int sortOrder = 1, bool isDefault = false, bool deleted = false) => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = exerciseId,
        Slug = slug,
        Name = $"Zone {slug}",
        Kind = "county",
        SortOrder = sortOrder,
        IsDefault = isDefault,
        Version = 1,
        DeletedAt = deleted ? PlantedWallClock : null,
    };

    /// <summary>A weather item with every staff-only column set to a sentinel.</summary>
    public static ContentItem Item(
        Guid exerciseId,
        Guid outletId,
        string kind,
        JsonObject payload,
        string slug,
        DateTimeOffset published,
        string status = ChannelVocabulary.StatusPublished,
        bool deleted = false,
        string? headline = null) => new()
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            ChannelId = ChannelVocabulary.Weather,
            Kind = kind,
            OutletId = outletId,
            Slug = slug,
            Status = status,
            Headline = headline ?? $"Headline {slug}",
            Dek = $"Dek {slug}",
            BodyHtml = $"{Sentinel}-BODY {slug}",
            PayloadJson = payload.ToJsonString(),
            Background = true,
            FeaturedRank = 3,
            ScheduledScenarioTime = status == ChannelVocabulary.StatusScheduled ? published : null,
            PublishedScenarioTime = status is ChannelVocabulary.StatusPublished or ChannelVocabulary.StatusRetracted ? published : null,
            PublishedWallClock = PlantedWallClock,
            RetractedScenarioTime = status == ChannelVocabulary.StatusRetracted ? published.AddMinutes(5) : null,
            CreatedScenarioTime = published.AddMinutes(-5),
            CreatedWallClock = PlantedWallClock,
            Origin = "inject",
            ActingHumanId = $"{Sentinel}-ACTING-HUMAN",
            InjectId = Guid.NewGuid(),
            ExternalSource = "cadence",
            ExternalRef = $"{Sentinel}-EXTREF-{Guid.NewGuid():N}",
            PublishOptionsJson = $"{{\"pairedPost\":{{\"text\":\"{Sentinel}-OPTIONS\"}}}}",
            LastError = $"{Sentinel}-LAST-ERROR",
            Version = 7,
            DeletedAt = deleted ? PlantedWallClock : null,
        };

    /// <summary>
    /// A STORED weather product payload with a planted staff-only <c>delivery</c> text, a stored <c>supersedesContentId</c>
    /// and an unknown staff key: none may reach the wire.
    /// </summary>
    public static JsonObject Product(
        string productType,
        string[] zones,
        DateTimeOffset effective,
        DateTimeOffset expires,
        string action = "new",
        string? supersedesPermalink = null)
    {
        var payload = new JsonObject
        {
            ["productType"] = productType,
            ["hazard"] = "tornado",
            ["action"] = action,
            ["zoneSlugs"] = new JsonArray([.. zones.Select(z => (JsonNode)JsonValue.Create(z)!)]),
            ["effectiveScenarioTime"] = effective.ToString("O", System.Globalization.CultureInfo.InvariantCulture),
            ["expiresScenarioTime"] = expires.ToString("O", System.Globalization.CultureInfo.InvariantCulture),
            ["actions"] = new JsonArray("Take shelter now."),
            ["delivery"] = new JsonObject
            {
                ["raiseAlert"] = true,
                ["post"] = new JsonObject { ["enabled"] = true, ["text"] = $"{Sentinel}-DELIVERY-TEXT" },
            },
            ["planningNote"] = $"{Sentinel}-PLANNING-NOTE",
        };
        if (productType == "warning")
        {
            payload["ibw"] = new JsonObject
            {
                ["what"] = "Radar-indicated tornado.",
                ["where"] = "Northern Kestrel County.",
                ["when"] = "Until 3:15 PM.",
                ["impacts"] = "Flying debris will be dangerous.",
            };
        }

        if (action != "new")
        {
            payload["supersedesContentId"] = Guid.NewGuid().ToString();
            payload["supersedesPermalink"] = supersedesPermalink;
        }

        return payload;
    }

    /// <summary>A stored forecast payload for one zone, distinguishable by <paramref name="tempF"/>.</summary>
    public static JsonObject Forecast(string zone, int tempF, string? discussion = null)
    {
        var payload = JsonNode.Parse($$"""
            {
              "zoneSlug": "{{zone}}",
              "current": {
                "tempF": {{tempF}}, "condition": "Partly Cloudy", "conditionCode": "partly_cloudy", "windMph": 12, "windDir": "S",
                "humidityPct": 74, "observedScenarioTime": "2026-12-02T10:55:00Z"
              },
              "periods": [
                {
                  "label": "This Afternoon", "tempF": {{tempF + 4}}, "condition": "Thunderstorms Likely",
                  "conditionCode": "thunderstorms", "precipPct": 70, "windText": "S 15 to 20 mph", "detail": "Storms after 1 PM."
                }
              ],
              "discussion": null,
              "uncertaintyNote": null,
              "planningNote": "{{Sentinel}}-FORECAST-NOTE"
            }
            """)!.AsObject();
        payload["discussion"] = discussion;
        return payload;
    }

    /// <summary>The DTO as the endpoint writes it (explicit property names, so default options match the wire).</summary>
    public static string Wire(object dto) => JsonSerializer.Serialize(dto, dto.GetType());
}

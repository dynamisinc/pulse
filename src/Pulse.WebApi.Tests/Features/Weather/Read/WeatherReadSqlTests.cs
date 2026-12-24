namespace Pulse.WebApi.Tests.Features.Weather.Read;

using System;
using System.Data.Common;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Weather.Zones;
using Xunit;

/// <summary>
/// Weather story 03 (#754) on REAL SQL: <c>GET /api/weather/site</c> and <c>GET /api/weather/summary</c> over the TestServer
/// host wired like <c>Program.cs</c> (<c>AddChannels()</c> + <c>AddWeather()</c>, <c>MapChannels()</c> + <c>MapWeather()</c>,
/// the SHIPPED channel gate), with a settable scenario clock. Proves the frozen wire keys, the one indistinguishable 404
/// (unknown zone = another exercise's zone = disabled channel = no scope), the time-jump snap, the XC-002 projection on the
/// wire, and the burst-safety query count of the service itself.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class WeatherReadSqlTests
{
    private static readonly DateTimeOffset T0 = WeatherReadRows.T0;

    private readonly MsSqlContainerFixture _fixture;

    public WeatherReadSqlTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
    }

    [RequiresDockerFact]
    public async Task BothRoutes_Answer200_WithTheFrozenKeySets_AndNoStaffOnlyValue()
    {
        var clock = new SettableExerciseClock { Now = T0 };
        await using var host = await StartAsync(clock);
        var exercise = await host.SeedExerciseAsync();
        await SeedWeatherAsync(host, exercise.ExerciseId);
        host.ActAs(exercise.ExerciseId, staffUserId: null);

        var siteResponse = await host.GetAsync("/api/weather/site");
        var summaryResponse = await host.GetAsync("/api/weather/summary?zone=north");

        siteResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        summaryResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        var site = await siteResponse.Content.ReadAsStringAsync();
        var summary = await summaryResponse.Content.ReadAsStringAsync();

        using var siteDocument = JsonDocument.Parse(site);
        var root = siteDocument.RootElement;
        Keys(root).Should().Equal("zone", "zones", "nowScenarioTime", "conditions", "forecast", "products");
        root.GetProperty("zone").GetProperty("slug").GetString().Should().Be("north");
        root.GetProperty("conditions").GetProperty("tempF").GetInt32().Should().Be(60);
        Keys(root.GetProperty("forecast")).Should().Equal("issuedScenarioTime", "periods", "discussion", "uncertaintyNote", "permalink");
        var product = root.GetProperty("products").EnumerateArray().Single();
        Keys(product).Should().Equal("summary", "state", "supersededBy");
        product.GetProperty("state").GetString().Should().Be("active");
        product.GetProperty("supersededBy").ValueKind.Should().Be(JsonValueKind.Null);
        var payload = product.GetProperty("summary").GetProperty("payload");
        payload.GetProperty("productType").GetString().Should().Be("warning", "summary.payload is the kind's projection");
        payload.TryGetProperty("delivery", out _).Should().BeFalse("the delivery block is staff-only (XC-002)");

        using var summaryDocument = JsonDocument.Parse(summary);
        Keys(summaryDocument.RootElement).Should().Equal("zone", "conditions", "activeWarningCount", "activeAlertCount", "top");
        summaryDocument.RootElement.GetProperty("top").GetProperty("headline").GetString().Should().Be("Tornado Warning for North");

        foreach (var wire in new[] { site, summary })
        {
            wire.Should().NotContain(WeatherReadRows.Sentinel).And.NotContain("2031-01-07");
        }
    }

    [RequiresDockerFact]
    public async Task AnUnknownZone_AnotherExercisesZone_ADisabledChannel_AndNoScope_AreTheSameBare404()
    {
        await using var host = await StartAsync(new SettableExerciseClock { Now = T0 });
        var a = await host.SeedExerciseAsync();
        var b = await host.SeedExerciseAsync();
        var disabled = await host.SeedExerciseAsync(enabledChannels: "social,news");
        await SeedWeatherAsync(host, a.ExerciseId);
        await using (var db = host.Db(a.ExerciseId))
        {
            db.WeatherZones.Add(WeatherReadRows.Zone(a.ExerciseId, "a-only", sortOrder: 5));
            await db.SaveChangesAsync();
        }

        await using (var db = host.Db(b.ExerciseId))
        {
            db.WeatherZones.Add(WeatherReadRows.Zone(b.ExerciseId, "north", isDefault: true));
            await db.SaveChangesAsync();
        }

        await using (var db = host.Db(disabled.ExerciseId))
        {
            db.WeatherZones.Add(WeatherReadRows.Zone(disabled.ExerciseId, "north", isDefault: true));
            await db.SaveChangesAsync();
        }

        foreach (var route in new[] { "/api/weather/site", "/api/weather/summary" })
        {
            host.ActAs(b.ExerciseId, staffUserId: null);
            var unknown = await Describe(await host.GetAsync($"{route}?zone=never-existed"));
            var crossExercise = await Describe(await host.GetAsync($"{route}?zone=a-only"));
            (await Describe(await host.GetAsync($"{route}?zone=north"))).Status.Should().Be(200, "B's own zone answers");

            host.ActAs(disabled.ExerciseId, staffUserId: null);
            var disabledChannel = await Describe(await host.GetAsync(route));

            host.ActAs(exerciseId: null, staffUserId: null);
            var noScope = await Describe(await host.GetAsync(route));

            unknown.Status.Should().Be(404);
            crossExercise.Should().Be(unknown, "{0}: another exercise's zone is indistinguishable from an unknown one", route);
            disabledChannel.Should().Be(unknown, "{0}: a disabled channel is the same 404", route);
            noScope.Should().Be(unknown, "{0}: no scope fails closed at the gate with the same 404", route);
        }
    }

    [RequiresDockerFact]
    public async Task ATimeJump_SnapsTheSite_OnTheNextRead_WithoutAnyWrite()
    {
        var clock = new SettableExerciseClock { Now = T0 };
        await using var host = await StartAsync(clock);
        var exercise = await host.SeedExerciseAsync();
        await SeedWeatherAsync(host, exercise.ExerciseId);
        await using (var db = host.Db(exercise.ExerciseId))
        {
            var outletId = (await db.Outlets.SingleAsync()).Id;
            db.ContentItems.Add(WeatherReadRows.Item(
                exercise.ExerciseId, outletId, ChannelVocabulary.KindForecast, WeatherReadRows.Forecast("north", 85), "later-forecast", T0.AddHours(2)));
            await db.SaveChangesAsync();
        }

        host.ActAs(exercise.ExerciseId, staffUserId: null);

        (await TempAsync(host)).Should().Be(60);
        clock.Now = T0.AddHours(2).AddMinutes(1);
        (await TempAsync(host)).Should().Be(85, "a forward jump past the later forecast makes it current");
        clock.Now = T0.AddMinutes(30);
        (await TempAsync(host)).Should().Be(60, "a backward jump hides it again: nothing was un-published");
    }

    [RequiresDockerFact]
    public async Task TheService_IsABoundedNumberOfQueries_WhateverTheItemCount()
    {
        var exerciseId = Guid.NewGuid();
        await using (var seed = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId }))
        {
            seed.Exercises.Add(new Exercise
            {
                OrganizationId = Organization.DefaultOrganizationId,
                Id = exerciseId,
                Name = "Kestrel County storm",
                TimeZone = "America/Chicago",
                Status = "live",
                CurrentScenarioTime = T0,
            });
            var outlet = WeatherReadRows.Outlet(exerciseId, WeatherReadHarness.OutletSlug);
            seed.Outlets.Add(outlet);
            seed.WeatherZones.Add(WeatherReadRows.Zone(exerciseId, "north", isDefault: true));
            for (var i = 0; i < 30; i++)
            {
                seed.ContentItems.Add(WeatherReadRows.Item(
                    exerciseId, outlet.Id, ChannelVocabulary.KindForecast, WeatherReadRows.Forecast("north", 40 + i), $"forecast-{i}", T0.AddMinutes(-i - 1)));
                seed.ContentItems.Add(WeatherReadRows.Item(
                    exerciseId, outlet.Id, ChannelVocabulary.KindWeatherProduct,
                    WeatherReadRows.Product(i % 2 == 0 ? "warning" : "watch", ["north"], T0.AddMinutes(-i - 1), T0.AddHours(1)), $"product-{i}", T0.AddMinutes(-i - 1)));
                seed.ContentItems.Add(WeatherReadRows.Item(
                    exerciseId, outlet.Id, ChannelVocabulary.KindWeatherProduct,
                    WeatherReadRows.Product("watch", ["north"], T0.AddDays(-2), T0.AddDays(-1), "update", $"/weather/weather-desk/product-{i}"),
                    $"old-update-{i}", T0.AddMinutes(-i).AddSeconds(-30)));
            }

            await seed.SaveChangesAsync();
        }

        var started = await CountAsync(exerciseId, new SettableExerciseClock { Now = T0 });
        var unstarted = await CountAsync(exerciseId, new SettableExerciseClock { Now = null });

        started.Summary.Should().Be(4, "zones + the in-force products read + their superseders read + the zone's forecasts read");
        started.Site.Should().Be(6, "plus the historic-context read and the projector's one media-row read (no listed product has media)");
        unstarted.Summary.Should().Be(5, "plus the one exercise-row read for the stored scenario instant when the clock has not started");
        unstarted.Site.Should().Be(7);
    }

    [RequiresDockerFact]
    public async Task TheSqlJsonFilters_KeepEveryInForceProduct_WithMixedOffsets_AndNeverStarveAZonesForecast()
    {
        var exerciseId = Guid.NewGuid();
        await using (var seed = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId }))
        {
            seed.Exercises.Add(new Exercise
            {
                OrganizationId = Organization.DefaultOrganizationId,
                Id = exerciseId,
                Name = "Kestrel County storm",
                TimeZone = "America/Chicago",
                Status = "live",
            });
            var outlet = WeatherReadRows.Outlet(exerciseId, WeatherReadHarness.OutletSlug);
            seed.Outlets.Add(outlet);
            seed.WeatherZones.Add(WeatherReadRows.Zone(exerciseId, "north", isDefault: true));
            seed.WeatherZones.Add(WeatherReadRows.Zone(exerciseId, "south", sortOrder: 2));
            seed.ContentItems.Add(WeatherReadRows.Item(
                exerciseId, outlet.Id, ChannelVocabulary.KindForecast, WeatherReadRows.Forecast("south", 33), "south-forecast", T0.AddHours(-30)));
            seed.ContentItems.Add(WeatherReadRows.Item(
                exerciseId, outlet.Id, ChannelVocabulary.KindWeatherProduct,
                WeatherReadRows.Product("warning", ["south"], T0.AddHours(-30), T0.AddHours(30)), "south-warning", T0.AddHours(-30)));

            // Expiry 09:30-05:00 = 14:30Z (in force; its string sorts BEFORE now's) and 14:30+01:00 = 13:30Z (expired; sorts after).
            var inForceOffset = WeatherReadRows.Product("watch", ["south"], T0.AddHours(-2), T0.AddHours(1));
            inForceOffset["expiresScenarioTime"] = "2026-12-02T09:30:00-05:00";
            seed.ContentItems.Add(WeatherReadRows.Item(
                exerciseId, outlet.Id, ChannelVocabulary.KindWeatherProduct, inForceOffset, "offset-watch", T0.AddHours(-2)));
            var expiredOffset = WeatherReadRows.Product("advisory", ["south"], T0.AddHours(-2), T0.AddHours(1));
            expiredOffset["expiresScenarioTime"] = "2026-12-02T14:30:00+01:00";
            seed.ContentItems.Add(WeatherReadRows.Item(
                exerciseId, outlet.Id, ChannelVocabulary.KindWeatherProduct, expiredOffset, "offset-advisory", T0.AddHours(-2)));

            for (var i = 0; i < 210; i++)
            {
                seed.ContentItems.Add(WeatherReadRows.Item(
                    exerciseId, outlet.Id, ChannelVocabulary.KindForecast, WeatherReadRows.Forecast("north", 50), $"north-forecast-{i}", T0.AddMinutes(-i - 1)));
            }

            for (var i = 0; i < 50; i++)
            {
                seed.ContentItems.Add(WeatherReadRows.Item(
                    exerciseId, outlet.Id, ChannelVocabulary.KindWeatherProduct,
                    WeatherReadRows.Product("advisory", ["north"], T0.AddHours(-20), T0.AddHours(-10)), $"north-old-{i}", T0.AddMinutes(-i - 1)));
            }

            await seed.SaveChangesAsync();
        }

        await using var db = new PulseDbContext(
            new DbContextOptionsBuilder<PulseDbContext>().UseSqlServer(_fixture.ConnectionString!).Options,
            new ExerciseContext { CurrentExerciseId = exerciseId });
        var clock = new SettableExerciseClock { Now = T0 };

        var summary = (await WeatherReadRows.Service(db, exerciseId, clock).GetSummaryAsync("south")).Value!;
        var site = (await WeatherReadRows.Service(db, exerciseId, clock).GetSiteAsync("south")).Value!;

        summary.ActiveWarningCount.Should().Be(1, "the old in-force warning is never behind a window");
        summary.ActiveAlertCount.Should().Be(2, "the warning and the watch whose -05:00 expiry is after now as an INSTANT");
        summary.Conditions!.TempF.Should().Be(33, "210 newer north forecasts never starve south's");
        site.Products.Select(p => (p.Summary.Slug, p.State)).Should().Equal(
            ("south-warning", "active"), ("offset-watch", "active"), ("offset-advisory", "expired"));
    }

    [RequiresDockerFact]
    public async Task TheRawSqlReads_NeverReachAnotherExercise_WithTheSameSlugsAndPermalinks_AndKeepEveryAuthoredExpiryFormat()
    {
        const string Desk = "/weather/weather-desk/";
        const string Leak = "BLEAK";
        await using var host = await StartAsync(new SettableExerciseClock { Now = T0 });
        var a = await host.SeedExerciseAsync();
        var b = await host.SeedExerciseAsync();

        // A: a forecast (60F), an active warning, an old in-force watch retired by an old EXPIRED cancel (the superseder step),
        // and four advisories whose expiries use every format the authoring regex allows.
        await SeedWeatherAsync(host, a.ExerciseId);
        await using (var db = host.Db(a.ExerciseId))
        {
            var outletId = (await db.Outlets.SingleAsync()).Id;
            db.ContentItems.Add(WeatherReadRows.Item(
                a.ExerciseId, outletId, ChannelVocabulary.KindWeatherProduct,
                WeatherReadRows.Product("watch", ["north"], T0.AddDays(-3), T0.AddDays(1)), "old-watch", T0.AddDays(-3)));
            db.ContentItems.Add(WeatherReadRows.Item(
                a.ExerciseId, outletId, ChannelVocabulary.KindWeatherProduct,
                WeatherReadRows.Product("watch", ["north"], T0.AddDays(-2), T0.AddDays(-1), "cancel", Desk + "old-watch"), "old-cancel", T0.AddDays(-2)));
            var formats = new[] { "2026-12-02T15:00Z", "2026-12-02T15:00:00Z", "2026-12-02T15:00:00.1234567Z", "2026-12-02T09:30:00-05:00" };
            for (var i = 0; i < formats.Length; i++)
            {
                var advisory = WeatherReadRows.Product("advisory", ["north"], T0.AddHours(-1), T0.AddHours(1));
                advisory["expiresScenarioTime"] = formats[i];
                db.ContentItems.Add(WeatherReadRows.Item(
                    a.ExerciseId, outletId, ChannelVocabulary.KindWeatherProduct, advisory, $"format-{i}", T0.AddMinutes(-30 - i)));
            }

            await db.SaveChangesAsync();
        }

        // B: the SAME outlet, zone and item slugs, a NEWER forecast (99F), its own active warnings, and a cancel naming the
        // permalink string A's warning also has.
        await using (var db = host.Db(b.ExerciseId))
        {
            var outlet = WeatherReadRows.Outlet(b.ExerciseId, WeatherReadHarness.OutletSlug);
            db.Outlets.Add(outlet);
            db.WeatherZones.Add(WeatherReadRows.Zone(b.ExerciseId, "north", isDefault: true));
            db.ContentItems.Add(WeatherReadRows.Item(
                b.ExerciseId, outlet.Id, ChannelVocabulary.KindForecast, WeatherReadRows.Forecast("north", 99, Leak), "forecast", T0.AddMinutes(-5)));
            db.ContentItems.Add(WeatherReadRows.Item(
                b.ExerciseId, outlet.Id, ChannelVocabulary.KindWeatherProduct,
                WeatherReadRows.Product("warning", ["north"], T0.AddMinutes(-40), T0.AddHours(3)), "tornado-warning", T0.AddMinutes(-40),
                headline: Leak + " warning"));
            db.ContentItems.Add(WeatherReadRows.Item(
                b.ExerciseId, outlet.Id, ChannelVocabulary.KindWeatherProduct,
                WeatherReadRows.Product("warning", ["north"], T0.AddMinutes(-3), T0.AddHours(3)), "b-only-warning", T0.AddMinutes(-3),
                headline: Leak + " second warning"));
            db.ContentItems.Add(WeatherReadRows.Item(
                b.ExerciseId, outlet.Id, ChannelVocabulary.KindWeatherProduct,
                WeatherReadRows.Product("warning", ["north"], T0.AddMinutes(-2), T0.AddHours(3), "cancel", Desk + "tornado-warning"), "cancel", T0.AddMinutes(-2),
                headline: Leak + " cancel"));
            await db.SaveChangesAsync();
        }

        host.ActAs(a.ExerciseId, staffUserId: null);
        var site = await (await host.GetAsync("/api/weather/site?zone=north")).Content.ReadAsStringAsync();
        var summary = await (await host.GetAsync("/api/weather/summary?zone=north")).Content.ReadAsStringAsync();

        site.Should().NotContain(Leak, "no row of exercise B reaches A's site through the raw-SQL reads");
        summary.Should().NotContain(Leak);
        using var siteDocument = JsonDocument.Parse(site);
        using var summaryDocument = JsonDocument.Parse(summary);
        siteDocument.RootElement.GetProperty("conditions").GetProperty("tempF").GetInt32().Should().Be(60, "B's newer forecast is not A's");
        var rows = siteDocument.RootElement.GetProperty("products").EnumerateArray()
            .Select(row => (
                Slug: row.GetProperty("summary").GetProperty("slug").GetString(),
                State: row.GetProperty("state").GetString(),
                By: row.GetProperty("supersededBy").ValueKind == JsonValueKind.Null ? null : row.GetProperty("supersededBy").GetProperty("permalink").GetString()))
            .ToList();
        rows.Should().Contain(("tornado-warning", "active", null), "B's cancel never cancels A's warning, though the permalink string is the same");
        rows.Where(row => row.Slug!.StartsWith("format-", StringComparison.Ordinal)).Should().HaveCount(4)
            .And.OnlyContain(row => row.State == "active", "every authored expiry format is compared as an instant and kept in force");
        rows.Should().Contain(("old-watch", "cancelled", Desk + "old-cancel"), "an old expired cancel is still loaded for its in-force target");
        summaryDocument.RootElement.GetProperty("activeWarningCount").GetInt32().Should().Be(1);
        summaryDocument.RootElement.GetProperty("activeAlertCount").GetInt32().Should().Be(5, "A's warning and four advisories; never B's, never the cancelled watch");
        summaryDocument.RootElement.GetProperty("top").GetProperty("headline").GetString().Should().Be("Tornado Warning for North");
    }

    private static string[] Keys(JsonElement element) => [.. element.EnumerateObject().Select(p => p.Name)];

    private static async Task<(int Status, string Body)> Describe(HttpResponseMessage response) =>
        ((int)response.StatusCode, await response.Content.ReadAsStringAsync());

    private static async Task<int> TempAsync(WeatherZoneTestHost host)
    {
        var response = await host.GetAsync("/api/weather/site?zone=north");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.GetProperty("conditions").GetProperty("tempF").GetInt32();
    }

    private Task<WeatherZoneTestHost> StartAsync(SettableExerciseClock clock) =>
        WeatherZoneTestHost.StartAsync(
            _fixture.ConnectionString!,
            services =>
            {
                services.RemoveAll<IExerciseClock>();
                services.AddSingleton<IExerciseClock>(clock);
            });

    /// <summary>A default zone "north", one forecast at T0-1h and one active warning for north.</summary>
    private static async Task SeedWeatherAsync(WeatherZoneTestHost host, Guid exerciseId)
    {
        await using var db = host.Db(exerciseId);
        var outlet = WeatherReadRows.Outlet(exerciseId, WeatherReadHarness.OutletSlug);
        db.Outlets.Add(outlet);
        db.WeatherZones.Add(WeatherReadRows.Zone(exerciseId, "north", isDefault: true));
        db.ContentItems.Add(WeatherReadRows.Item(
            exerciseId, outlet.Id, ChannelVocabulary.KindForecast, WeatherReadRows.Forecast("north", 60), "forecast", T0.AddHours(-1)));
        db.ContentItems.Add(WeatherReadRows.Item(
            exerciseId, outlet.Id, ChannelVocabulary.KindWeatherProduct,
            WeatherReadRows.Product("warning", ["north"], T0.AddMinutes(-20), T0.AddHours(1)), "tornado-warning", T0.AddMinutes(-20),
            headline: "Tornado Warning for North"));
        await db.SaveChangesAsync();
    }

    private async Task<(int Summary, int Site)> CountAsync(Guid exerciseId, SettableExerciseClock clock)
    {
        var counter = new CommandCounter();
        var options = new DbContextOptionsBuilder<PulseDbContext>()
            .UseSqlServer(_fixture.ConnectionString!)
            .AddInterceptors(counter)
            .Options;

        await using (var db = new PulseDbContext(options, new ExerciseContext { CurrentExerciseId = exerciseId }))
        {
            (await WeatherReadRows.Service(db, exerciseId, clock).GetSummaryAsync(null)).Value.Should().NotBeNull();
        }

        var summary = counter.Reset();
        await using (var db = new PulseDbContext(options, new ExerciseContext { CurrentExerciseId = exerciseId }))
        {
            (await WeatherReadRows.Service(db, exerciseId, clock).GetSiteAsync("north")).Value!.Products.Should().NotBeEmpty();
        }

        return (summary, counter.Reset());
    }

    /// <summary>Counts the commands a context sends.</summary>
    private sealed class CommandCounter : DbCommandInterceptor
    {
        private int _count;

        public int Reset() => Interlocked.Exchange(ref _count, 0);

        public override InterceptionResult<DbDataReader> ReaderExecuting(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result)
        {
            Interlocked.Increment(ref _count);
            return base.ReaderExecuting(command, eventData, result);
        }

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            Interlocked.Increment(ref _count);
            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }

        public override InterceptionResult<object> ScalarExecuting(
            DbCommand command, CommandEventData eventData, InterceptionResult<object> result)
        {
            Interlocked.Increment(ref _count);
            return base.ScalarExecuting(command, eventData, result);
        }

        public override ValueTask<InterceptionResult<object>> ScalarExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<object> result, CancellationToken cancellationToken = default)
        {
            Interlocked.Increment(ref _count);
            return base.ScalarExecutingAsync(command, eventData, result, cancellationToken);
        }
    }
}

/// <summary>An <see cref="IExerciseClock"/> whose scenario now a test sets (null = not started), for every exercise.</summary>
internal sealed class SettableExerciseClock : IExerciseClock
{
    public DateTimeOffset? Now { get; set; }

    public void Start(Guid exerciseId, DateTimeOffset scenarioStart, TimeZoneInfo timeZone) => Now = scenarioStart;

    public bool StartIfUnstarted(Guid exerciseId, DateTimeOffset scenarioStart, TimeZoneInfo timeZone)
    {
        var started = Now is null;
        Now ??= scenarioStart;
        return started;
    }

    public void Freeze(Guid exerciseId)
    {
    }

    public void Unfreeze(Guid exerciseId)
    {
    }

    public void Jump(Guid exerciseId, int scenarioMinutes) => Now = Now?.AddMinutes(scenarioMinutes);

    public int CurrentScenarioMinute(Guid exerciseId) => 0;

    public DateTimeOffset? CurrentScenarioTime(Guid exerciseId) => Now;

    public bool IsFrozen(Guid exerciseId) => false;

    public bool IsRunning(Guid exerciseId) => Now is not null;
}

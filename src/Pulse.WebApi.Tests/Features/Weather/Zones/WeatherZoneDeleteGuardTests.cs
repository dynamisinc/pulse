namespace Pulse.WebApi.Tests.Features.Weather.Zones;

using System;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Zones;
using Pulse.WebApi.Tests.Features.Weather.Read;
using Xunit;

/// <summary>
/// Weather story 13 review (Critical): a zone cannot be deleted while a published product in force names it, because the
/// alert bar ignores zones and would keep announcing a warning the site no longer shows. In-memory store with the REAL
/// central filter (no Docker); the rule is the site's own (<c>WeatherCandidateLoader.CurrentProductsForZoneAsync</c>), so
/// these cases double as "the site still shows it" cases. The HTTP 409 on real SQL is in <c>WeatherZoneEndpointsTests</c>.
/// </summary>
public sealed class WeatherZoneDeleteGuardTests : IDisposable
{
    private static readonly DateTimeOffset Now = WeatherZoneHarness.ScenarioNow;

    private readonly WeatherZoneHarness _harness = new();

    public void Dispose() => _harness.Dispose();

    [Fact]
    public async Task AWarningInForce_NamingOnlyTheZone_Is409WithTheCount_AndTheZoneStays()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddZone(exercise, "harbor", sortOrder: 2);
        var outlet = AddOutlet(exercise);
        AddProduct(exercise, outlet, "tor-1", ["north"], headline: "Tornado Warning for Northern Kestrel County");

        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version);

        result.Outcome.Should().Be(WeatherZoneOutcome.Conflict);
        result.InForceCount.Should().Be(1);
        result.Message.Should().Be(
            "1 product is still in force in this zone (Tornado Warning for Northern Kestrel County). "
            + "Cancel it or let it expire before deleting the zone.");
        result.CurrentItem.Should().NotBeNull();
        result.CurrentItem!.Slug.Should().Be("north");
        result.CurrentItem.IsDefault.Should().BeTrue("nothing moved: the default was not promoted away");

        var zones = await _harness.AllZonesAsync(exercise);
        zones.Single(z => z.Id == north.Id).Should().Match<WeatherZone>(
            z => z.DeletedAt == null && z.IsDefault && z.Version == 1, "the refused delete changed nothing");
        zones.Single(z => z.Slug == "harbor").Should().Match<WeatherZone>(z => !z.IsDefault && z.Version == 1);
        (await _harness.ZoneEventsAsync(exercise)).Should().BeEmpty("a refused delete emits no weather_zone_changed event");
    }

    [Fact]
    public async Task ThePending_WarningAndASecondProduct_BothCount_MostSevereNamedFirst()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        var outlet = AddOutlet(exercise);
        AddProduct(exercise, outlet, "adv-1", ["north"], productType: "advisory", headline: "Wind Advisory");
        AddProduct(
            exercise, outlet, "tor-pending", ["north"], headline: "Tornado Warning",
            effective: Now.AddMinutes(30), expires: Now.AddHours(2));

        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version);

        result.Outcome.Should().Be(WeatherZoneOutcome.Conflict);
        result.InForceCount.Should().Be(2, "a pending product is in the site's current group too");
        result.Message.Should().StartWith("2 products are still in force in this zone (Tornado Warning; Wind Advisory). Cancel them");
    }

    [Fact]
    public async Task AProduct_NamingTheZoneAndAnotherLiveZone_StillBlocks()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddZone(exercise, "harbor", sortOrder: 2);
        var outlet = AddOutlet(exercise);
        AddProduct(exercise, outlet, "tor-both", ["harbor", "north"]);

        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version);

        result.Outcome.Should().Be(WeatherZoneOutcome.Conflict, "any product in force naming the slug blocks");
        result.InForceCount.Should().Be(1);
        (await _harness.AllZonesAsync(exercise)).Should().OnlyContain(z => z.DeletedAt == null);
    }

    [Theory]
    [InlineData("cancelled")]
    [InlineData("superseded")]
    [InlineData("expired")]
    [InlineData("retracted")]
    [InlineData("draft")]
    public async Task TheDelete_IsAllowed_OnceTheWarningIsNoLongerInForce(string how)
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddZone(exercise, "harbor", sortOrder: 2);
        var outlet = AddOutlet(exercise);
        var permalink = ContentPermalinks.Build(ChannelVocabulary.Weather, outlet.Slug, "tor-1");
        switch (how)
        {
            case "cancelled":
                AddProduct(exercise, outlet, "tor-1", ["north"]);
                AddProduct(exercise, outlet, "tor-1-can", ["north"], action: "cancel", supersedes: permalink, published: Now.AddMinutes(-2));
                break;
            case "superseded":
                // The update moves the warning to harbor only: north is no longer named by anything in force.
                AddProduct(exercise, outlet, "tor-1", ["north"]);
                AddProduct(exercise, outlet, "tor-1-upd", ["harbor"], action: "update", supersedes: permalink, published: Now.AddMinutes(-2));
                break;
            case "expired":
                AddProduct(exercise, outlet, "tor-1", ["north"], effective: Now.AddHours(-2), expires: Now.AddMinutes(-1));
                break;
            case "retracted":
                AddProduct(exercise, outlet, "tor-1", ["north"], status: ChannelVocabulary.StatusRetracted);
                break;
            case "draft":
                AddProduct(exercise, outlet, "tor-1", ["north"], status: ChannelVocabulary.StatusDraft);
                break;
        }

        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version);

        result.Outcome.Should().Be(WeatherZoneOutcome.Deleted, $"a {how} warning is not in force");
        (await _harness.AllZonesAsync(exercise)).Single(z => z.Id == north.Id).DeletedAt.Should().NotBeNull();
    }

    [Fact]
    public async Task AnUpdate_ThatSupersedesTheWarning_ButStillNamesTheZone_StillBlocks()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        var outlet = AddOutlet(exercise);
        var permalink = ContentPermalinks.Build(ChannelVocabulary.Weather, outlet.Slug, "tor-1");
        AddProduct(exercise, outlet, "tor-1", ["north"]);
        AddProduct(exercise, outlet, "tor-1-upd", ["north"], action: "update", supersedes: permalink, published: Now.AddMinutes(-2));

        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version);

        result.InForceCount.Should().Be(1, "the superseded original no longer counts; its update does");
    }

    [Fact]
    public async Task AForecast_ForTheZone_DoesNotBlock()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        var outlet = AddOutlet(exercise);
        AddItem(exercise, outlet, ChannelVocabulary.KindForecast, WeatherReadRows.Forecast("north", 61), "fc-1", Now.AddMinutes(-5));

        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version);

        result.Outcome.Should().Be(WeatherZoneOutcome.Deleted, "a forecast is not a warning; it drops off the site with the zone");
    }

    [Fact]
    public async Task AnotherExercisesWarning_WithTheSameSlug_DoesNotBlock()
    {
        var (exerciseA, staffA) = _harness.NewExercise();
        var (exerciseB, staffB) = _harness.NewExercise();
        var northA = _harness.AddZone(exerciseA, "north", isDefault: true);
        var northB = _harness.AddZone(exerciseB, "north", isDefault: true);
        AddProduct(exerciseB, AddOutlet(exerciseB), "tor-b", ["north"]);

        var resultA = await _harness.Service(exerciseA, staffA).DeleteAsync(northA.Id, northA.Version);
        var resultB = await _harness.Service(exerciseB, staffB).DeleteAsync(northB.Id, northB.Version);

        resultA.Outcome.Should().Be(WeatherZoneOutcome.Deleted, "B's warning is invisible from A (XC-001)");
        resultB.Outcome.Should().Be(WeatherZoneOutcome.Conflict, "the same warning does block in its own exercise");
        resultB.InForceCount.Should().Be(1, "only B's own product is counted");
    }

    [Fact]
    public async Task AStaleVersion_IsStillTheStale409_NotTheInForceOne()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        AddProduct(exercise, AddOutlet(exercise), "tor-1", ["north"]);

        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, version: 9);

        result.Message.Should().Be(WeatherZoneService.StaleVersionMessage);
        result.InForceCount.Should().BeNull();
    }

    [Fact]
    public void TheMessage_NamesThreeHeadlines_AndCountsTheRest()
    {
        WeatherZoneService.InForceMessage(["A", "B", "C", "D", "E"]).Should().Be(
            "5 products are still in force in this zone (A; B; C; and 2 more). Cancel them or let them expire before deleting the zone.");
    }

    [Fact]
    public async Task TheRefusal_OnTheWire_IsAProblemDetails409_WithDetailItemAndInForceCount()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        var outlet = AddOutlet(exercise);
        AddProduct(exercise, outlet, "tor-1", ["north"], headline: "Tornado Warning");
        AddProduct(exercise, outlet, "svr-1", ["north"], productType: "watch", headline: "Severe Thunderstorm Watch");
        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version);

        var (status, root) = await ExecuteAsync(WeatherZoneEndpoints.ToResult(result));

        status.Should().Be(StatusCodes.Status409Conflict);
        root.GetProperty("status").GetInt32().Should().Be(409);
        root.GetProperty("detail").GetString().Should().StartWith("2 products are still in force in this zone (Tornado Warning; Severe");
        root.GetProperty(WeatherZoneEndpoints.InForceCountExtension).GetInt32().Should().Be(2);
        root.GetProperty(WeatherZoneEndpoints.ConflictItemExtension).GetProperty("slug").GetString().Should().Be("north");
        root.GetProperty(WeatherZoneEndpoints.ConflictItemExtension).GetProperty("version").GetInt32().Should().Be(1);
    }

    [Fact]
    public async Task AStale409_OnTheWire_CarriesNoInForceCount()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, version: 9);

        var (status, root) = await ExecuteAsync(WeatherZoneEndpoints.ToResult(result));

        status.Should().Be(StatusCodes.Status409Conflict);
        root.TryGetProperty(WeatherZoneEndpoints.InForceCountExtension, out _).Should().BeFalse();
        root.TryGetProperty(WeatherZoneEndpoints.ConflictItemExtension, out _).Should().BeTrue();
    }

    private static async Task<(int Status, JsonElement Root)> ExecuteAsync(IResult result)
    {
        await using var services = new ServiceCollection().AddLogging().BuildServiceProvider();
        var context = new DefaultHttpContext { RequestServices = services };
        await using var body = new MemoryStream();
        context.Response.Body = body;
        await result.ExecuteAsync(context);
        body.Position = 0;
        using var document = await JsonDocument.ParseAsync(body);
        return (context.Response.StatusCode, document.RootElement.Clone());
    }

    private Outlet AddOutlet(Guid exerciseId)
    {
        var outlet = WeatherReadRows.Outlet(exerciseId, WeatherReadHarness.OutletSlug);
        using var db = _harness.Db(exerciseId);
        db.Outlets.Add(outlet);
        db.SaveChanges();
        return outlet;
    }

    private void AddProduct(
        Guid exerciseId,
        Outlet outlet,
        string slug,
        string[] zones,
        string productType = "warning",
        string action = "new",
        string? supersedes = null,
        string? headline = null,
        DateTimeOffset? effective = null,
        DateTimeOffset? expires = null,
        DateTimeOffset? published = null,
        string status = ChannelVocabulary.StatusPublished) =>
        AddItem(
            exerciseId,
            outlet,
            ChannelVocabulary.KindWeatherProduct,
            WeatherReadRows.Product(productType, zones, effective ?? Now.AddMinutes(-10), expires ?? Now.AddHours(1), action, supersedes),
            slug,
            published ?? Now.AddMinutes(-10),
            status,
            headline);

    private void AddItem(
        Guid exerciseId,
        Outlet outlet,
        string kind,
        JsonObject payload,
        string slug,
        DateTimeOffset published,
        string status = ChannelVocabulary.StatusPublished,
        string? headline = null)
    {
        using var db = _harness.Db(exerciseId);
        db.ContentItems.Add(WeatherReadRows.Item(exerciseId, outlet.Id, kind, payload, slug, published, status, headline: headline));
        db.SaveChanges();
    }
}

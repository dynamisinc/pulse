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
/// Weather story 13 review (Critical) and cold review H-1/H-2: a zone cannot be deleted while any unexpired draft, scheduled
/// or published weather product names it (<c>WeatherZoneUsage</c>), because the alert bar ignores zones and would keep, or
/// later raise, a warning the site does not show. In-memory store with the REAL central filter (no Docker). The HTTP 409 on
/// real SQL is in <c>WeatherZoneEndpointsTests</c>; the publish side is <c>WeatherZonePublishGateTests</c>.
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
            "1 product still uses this zone (Tornado Warning for Northern Kestrel County). "
            + "Retract or delete it, move it to another zone, or let it expire before deleting the zone.");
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
    public async Task AProductPublishedAfterNow_ByABackwardJump_StillBlocks()
    {
        // H-1: published at T0+1h, then the clock was jumped back to T0. The site hides it until 15:00 again, but the
        // converger keeps its alert (D-03-4), so the zone must stay.
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        AddProduct(
            exercise, AddOutlet(exercise), "tor-later", ["north"],
            published: Now.AddHours(1), effective: Now.AddHours(1), expires: Now.AddHours(2));

        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version);

        result.Outcome.Should().Be(WeatherZoneOutcome.Conflict);
        result.InForceCount.Should().Be(1, "publish time is not compared");
    }

    [Theory]
    [InlineData(ChannelVocabulary.StatusDraft, "Tornado Warning (draft)")]
    [InlineData(ChannelVocabulary.StatusScheduled, "Tornado Warning (scheduled)")]
    public async Task ADraftOrScheduledProduct_Blocks_AndIsMarkedInTheMessage(string status, string named)
    {
        // H-2: a draft or scheduled product would otherwise outlive the zone into force.
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        AddProduct(exercise, AddOutlet(exercise), "tor-1", ["north"], status: status, headline: "Tornado Warning");

        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version);

        result.Outcome.Should().Be(WeatherZoneOutcome.Conflict);
        result.InForceCount.Should().Be(1);
        result.Message.Should().Contain($"({named})");
    }

    [Fact]
    public async Task TheMessage_ListsPublishedFirst_ThenScheduled_ThenDrafts_MostSevereFirst()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        var outlet = AddOutlet(exercise);
        AddProduct(exercise, outlet, "d-1", ["north"], status: ChannelVocabulary.StatusDraft, headline: "Flood Watch");
        AddProduct(exercise, outlet, "a-1", ["north"], productType: "advisory", headline: "Wind Advisory");
        AddProduct(exercise, outlet, "s-1", ["north"], status: ChannelVocabulary.StatusScheduled, headline: "Winter Storm Watch");
        AddProduct(exercise, outlet, "w-1", ["north"], headline: "Tornado Warning");

        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version);

        result.InForceCount.Should().Be(4);
        result.Message.Should().Be(
            "4 products still use this zone (Tornado Warning; Wind Advisory; Winter Storm Watch (scheduled); and 1 more). "
            + "Retract or delete them, move them to another zone, or let them expire before deleting the zone.");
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

        result.Outcome.Should().Be(WeatherZoneOutcome.Conflict, "any product using the slug blocks");
        result.InForceCount.Should().Be(1);
        (await _harness.AllZonesAsync(exercise)).Should().OnlyContain(z => z.DeletedAt == null);
    }

    [Fact]
    public async Task ACancelledWarning_AndItsCancelNotice_StillBlock_UntilTheyExpireOrAreRetracted()
    {
        // Conservative on purpose: retracting the cancel would put the warning back in force.
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        var outlet = AddOutlet(exercise);
        var permalink = ContentPermalinks.Build(ChannelVocabulary.Weather, outlet.Slug, "tor-1");
        AddProduct(exercise, outlet, "tor-1", ["north"]);
        AddProduct(exercise, outlet, "tor-1-can", ["north"], action: "cancel", supersedes: permalink, published: Now.AddMinutes(-2));

        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version);

        result.InForceCount.Should().Be(2);
    }

    [Theory]
    [InlineData("expired")]
    [InlineData("retracted")]
    [InlineData("deleted")]
    [InlineData("moved")]
    public async Task TheDelete_IsAllowed_WhenNoProductUsesTheZoneAnyMore(string how)
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddZone(exercise, "harbor", sortOrder: 2);
        var outlet = AddOutlet(exercise);
        switch (how)
        {
            case "expired":
                AddProduct(exercise, outlet, "tor-1", ["north"], effective: Now.AddHours(-2), expires: Now.AddMinutes(-1));
                AddProduct(
                    exercise, outlet, "tor-d", ["north"], status: ChannelVocabulary.StatusDraft,
                    effective: Now.AddHours(-2), expires: Now);
                break;
            case "retracted":
                AddProduct(exercise, outlet, "tor-1", ["north"], status: ChannelVocabulary.StatusRetracted);
                break;
            case "deleted":
                AddProduct(exercise, outlet, "tor-1", ["north"], status: ChannelVocabulary.StatusDraft, deleted: true);
                break;
            case "moved":
                AddProduct(exercise, outlet, "tor-1", ["harbor"]);
                break;
        }

        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version);

        result.Outcome.Should().Be(WeatherZoneOutcome.Deleted, $"a {how} product does not use the zone");
        (await _harness.AllZonesAsync(exercise)).Single(z => z.Id == north.Id).DeletedAt.Should().NotBeNull();
    }

    [Fact]
    public async Task AForecast_ForTheZone_DoesNotBlock()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        var outlet = AddOutlet(exercise);
        AddItem(exercise, outlet, ChannelVocabulary.KindForecast, WeatherReadRows.Forecast("north", 61), "fc-1", Now.AddMinutes(-5));
        AddItem(
            exercise, outlet, ChannelVocabulary.KindForecast, WeatherReadRows.Forecast("north", 62), "fc-2", Now.AddMinutes(-5),
            ChannelVocabulary.StatusDraft);

        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version);

        result.Outcome.Should().Be(WeatherZoneOutcome.Deleted, "a forecast is not a warning; it drops off the site with the zone");
    }

    [Fact]
    public async Task AnotherExercisesProducts_WithTheSameSlug_DoNotBlock()
    {
        var (exerciseA, staffA) = _harness.NewExercise();
        var (exerciseB, staffB) = _harness.NewExercise();
        var northA = _harness.AddZone(exerciseA, "north", isDefault: true);
        var northB = _harness.AddZone(exerciseB, "north", isDefault: true);
        var outletB = AddOutlet(exerciseB);
        AddProduct(exerciseB, outletB, "tor-b", ["north"]);
        AddProduct(exerciseB, outletB, "tor-b-draft", ["north"], status: ChannelVocabulary.StatusDraft);

        var resultA = await _harness.Service(exerciseA, staffA).DeleteAsync(northA.Id, northA.Version);
        var resultB = await _harness.Service(exerciseB, staffB).DeleteAsync(northB.Id, northB.Version);

        resultA.Outcome.Should().Be(WeatherZoneOutcome.Deleted, "B's products are invisible from A (XC-001)");
        resultB.Outcome.Should().Be(WeatherZoneOutcome.Conflict, "the same products do block in their own exercise");
        resultB.InForceCount.Should().Be(2, "only B's own products are counted");
    }

    [Fact]
    public async Task AStaleVersion_IsStillTheStale409_NotTheInUseOne()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        AddProduct(exercise, AddOutlet(exercise), "tor-1", ["north"]);

        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, version: 9);

        result.Message.Should().Be(WeatherZoneService.StaleVersionMessage);
        result.InForceCount.Should().BeNull();
    }

    [Fact]
    public async Task TheRefusal_OnTheWire_IsAProblemDetails409_WithDetailItemAndInForceCount()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        var outlet = AddOutlet(exercise);
        AddProduct(exercise, outlet, "tor-1", ["north"], headline: "Tornado Warning");
        AddProduct(exercise, outlet, "svr-1", ["north"], productType: "watch", headline: "Severe Thunderstorm Watch",
            status: ChannelVocabulary.StatusDraft);
        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version);

        var (status, root) = await ExecuteAsync(WeatherZoneEndpoints.ToResult(result));

        status.Should().Be(StatusCodes.Status409Conflict);
        root.GetProperty("status").GetInt32().Should().Be(409);
        root.GetProperty("detail").GetString().Should().StartWith(
            "2 products still use this zone (Tornado Warning; Severe Thunderstorm Watch (draft)).");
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

    // ---- L-4: the branches that make a product block --------------------------------------------------

    [Fact]
    public async Task AProductWhoseStoredExpiryDoesNotRead_Blocks()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        var payload = WeatherReadRows.Product("warning", ["north"], Now.AddHours(-3), Now.AddHours(-2));
        payload["expiresScenarioTime"] = "not an instant";
        AddItem(exercise, AddOutlet(exercise), ChannelVocabulary.KindWeatherProduct, payload, "tor-x", Now.AddHours(-3));

        var result = await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version);

        result.InForceCount.Should().Be(1, "an expiry that cannot be read is never assumed past");
    }

    [Fact]
    public async Task WithNoKnownScenarioNow_EvenAnExpiredLookingProductBlocks()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        AddProduct(exercise, AddOutlet(exercise), "tor-old", ["north"], effective: Now.AddHours(-3), expires: Now.AddHours(-2));

        var unknown = await _harness.Service(exercise, staff, clockUnknown: true).DeleteAsync(north.Id, north.Version);
        var known = await _harness.Service(exercise, staff).UsageAsync(north.Id);

        unknown.InForceCount.Should().Be(1, "with no scenario now nothing can be called expired");
        known.Value!.Count.Should().Be(0, "control: with the clock known the same product has expired");
    }

    // ---- M-1: the usage read is the guard's rule on the wire ------------------------------------------

    [Fact]
    public async Task TheUsageRead_MatchesTheDeleteGuard_ItemForItem_InTheSameOrder()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddZone(exercise, "harbor", sortOrder: 2);
        var outlet = AddOutlet(exercise);
        AddProduct(exercise, outlet, "d-1", ["north"], status: ChannelVocabulary.StatusDraft, headline: "Flood Watch");
        AddProduct(exercise, outlet, "w-1", ["north", "harbor"], headline: "Tornado Warning");
        AddProduct(exercise, outlet, "later", ["north"], headline: "Later Warning", published: Now.AddHours(1),
            effective: Now.AddHours(1), expires: Now.AddHours(2));
        AddProduct(exercise, outlet, "exp", ["north"], headline: "Expired", effective: Now.AddHours(-3), expires: Now.AddHours(-1));
        AddProduct(exercise, outlet, "ret", ["north"], headline: "Retracted", status: ChannelVocabulary.StatusRetracted);
        AddProduct(exercise, outlet, "other", ["harbor"], headline: "Harbor only");
        AddItem(exercise, outlet, ChannelVocabulary.KindForecast, WeatherReadRows.Forecast("north", 60), "fc", Now.AddMinutes(-5));

        var usage = (await _harness.Service(exercise, staff).UsageAsync(north.Id)).Value!;
        var refused = await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version);

        usage.Count.Should().Be(3).And.Be(refused.InForceCount, "the same rule, the same count");
        usage.Truncated.Should().BeFalse();
        usage.Items.Select(item => (item.Headline, item.Status)).Should().Equal(
            ("Later Warning", "published"), ("Tornado Warning", "published"), ("Flood Watch", "draft"));
        usage.Items[1].ExpiresScenarioTime.Should().Be(Now.AddHours(1).ToString("O", System.Globalization.CultureInfo.InvariantCulture));
        usage.Items.Select(item => Guid.TryParse(item.Id, out var parsed)).Should().OnlyContain(ok => ok);
        refused.Message.Should().StartWith("3 products still use this zone (Later Warning; Tornado Warning; Flood Watch (draft)).");
    }

    [Fact]
    public async Task TheUsageRead_IsZero_WhenTheDeleteWouldSucceed()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        AddProduct(exercise, AddOutlet(exercise), "ret", ["north"], status: ChannelVocabulary.StatusRetracted);

        var usage = (await _harness.Service(exercise, staff).UsageAsync(north.Id)).Value!;

        usage.Count.Should().Be(0);
        usage.Items.Should().BeEmpty();
        (await _harness.Service(exercise, staff).DeleteAsync(north.Id, north.Version)).Outcome.Should().Be(WeatherZoneOutcome.Deleted);
    }

    [Fact]
    public async Task TheUsageRead_IsCapped_AndSaysSo_WhileCountStaysFull()
    {
        var (exercise, staff) = _harness.NewExercise();
        var north = _harness.AddZone(exercise, "north", isDefault: true);
        var outlet = AddOutlet(exercise);
        for (var i = 0; i < WeatherZoneService.UsageItemCap + 2; i++)
        {
            AddProduct(exercise, outlet, $"d-{i:D2}", ["north"], status: ChannelVocabulary.StatusDraft, headline: $"Draft {i:D2}");
        }

        var usage = (await _harness.Service(exercise, staff).UsageAsync(north.Id)).Value!;

        usage.Count.Should().Be(WeatherZoneService.UsageItemCap + 2);
        usage.Items.Should().HaveCount(WeatherZoneService.UsageItemCap);
        usage.Truncated.Should().BeTrue();
    }

    [Fact]
    public async Task TheUsageRead_IsExerciseScoped_AndAnUnknownDeletedOrForeignZoneIsTheOne404()
    {
        var (exerciseA, staffA) = _harness.NewExercise();
        var (exerciseB, staffB) = _harness.NewExercise();
        var northA = _harness.AddZone(exerciseA, "north", isDefault: true);
        var northB = _harness.AddZone(exerciseB, "north", isDefault: true);
        var gone = _harness.AddZone(exerciseA, "gone", sortOrder: 2, deleted: true);
        AddProduct(exerciseB, AddOutlet(exerciseB), "tor-b", ["north"]);

        (await _harness.Service(exerciseA, staffA).UsageAsync(northA.Id)).Value!.Count.Should().Be(0, "B's product is invisible from A");
        (await _harness.Service(exerciseB, staffB).UsageAsync(northB.Id)).Value!.Count.Should().Be(1);
        foreach (var id in new[] { northB.Id, gone.Id, Guid.NewGuid() })
        {
            var result = await _harness.Service(exerciseA, staffA).UsageAsync(id);
            result.Outcome.Should().Be(WeatherZoneOutcome.NotFound);
            result.Message.Should().Be(WeatherZoneResult.NotFoundMessage, "indistinguishable from unknown (XC-001)");
        }

        (await _harness.Service(exerciseA, staffUserId: null).UsageAsync(northA.Id)).Outcome.Should().Be(
            WeatherZoneOutcome.ScopeUnresolved, "no staff session: fail closed");
        (await _harness.Service(null, staffA).UsageAsync(northA.Id)).Outcome.Should().Be(WeatherZoneOutcome.ScopeUnresolved);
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
        string status = ChannelVocabulary.StatusPublished,
        bool deleted = false) =>
        AddItem(
            exerciseId,
            outlet,
            ChannelVocabulary.KindWeatherProduct,
            WeatherReadRows.Product(productType, zones, effective ?? Now.AddMinutes(-10), expires ?? Now.AddHours(1), action, supersedes),
            slug,
            published ?? Now.AddMinutes(-10),
            status,
            headline,
            deleted);

    private void AddItem(
        Guid exerciseId,
        Outlet outlet,
        string kind,
        JsonObject payload,
        string slug,
        DateTimeOffset published,
        string status = ChannelVocabulary.StatusPublished,
        string? headline = null,
        bool deleted = false)
    {
        using var db = _harness.Db(exerciseId);
        db.ContentItems.Add(WeatherReadRows.Item(exerciseId, outlet.Id, kind, payload, slug, published, status, deleted, headline));
        db.SaveChanges();
    }
}

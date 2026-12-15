namespace Pulse.WebApi.Tests.Features.Weather.Read;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;
using Xunit;

/// <summary>
/// Weather story 03 (#754), gate-1 review folds, all runnable without Docker (in-memory store, REAL filters, REAL kind
/// descriptors): a <c>cancel</c> notice is never a hazard in effect (H-1); supersession by update / upgrade / cancel retires a
/// product and is carried on the row as <c>supersededBy</c> (review decision 1, M-1); an in-effect product and a zone's
/// current forecast are never starved by other items (H-2); one bad row never fails the read (M-3); the product row carries
/// its payload inside <c>summary</c> only (L-1); the current-forecast tie-break is meaningful and provider-independent (L-2).
/// Assertions read the WIRE JSON, the shape the frontend mirrors.
/// </summary>
public sealed class WeatherReadSupersessionTests : IDisposable
{
    private const string Forecast = ChannelVocabulary.KindForecast;
    private const string Product = ChannelVocabulary.KindWeatherProduct;
    private const string Desk = "/weather/weather-desk/";

    private static readonly DateTimeOffset T0 = WeatherReadRows.T0;

    private readonly WeatherReadHarness _harness = new();

    public void Dispose() => _harness.Dispose();

    // ---- H-1: a cancel is a notice, never a hazard in effect -----------------------------------------

    [Fact]
    public async Task ACancelNotice_IsNeverCountedOrTop_AndBothItAndItsTargetAreHistoric()
    {
        var exercise = NorthExercise();
        AddProduct(exercise, "warning", ["north"], T0.AddMinutes(-20), T0.AddHours(1), "tw", T0.AddMinutes(-20));
        AddProduct(
            exercise, "warning", ["north"], T0.AddMinutes(-5), T0.AddHours(1), "tw-cancel", T0.AddMinutes(-5),
            action: "cancel", supersedes: "tw", headline: "Tornado Warning CANCELLED");

        var summary = await SummaryAsync(exercise, "north");
        var rows = await RowsAsync(exercise, "north");

        summary.GetProperty("activeWarningCount").GetInt32().Should().Be(0, "a cancel clears the warning and raises nothing (story 04)");
        summary.GetProperty("activeAlertCount").GetInt32().Should().Be(0);
        summary.GetProperty("top").ValueKind.Should().Be(JsonValueKind.Null);
        rows.Select(r => r.Slug).Should().Equal(["tw-cancel", "tw"], "no current group: both are historic, newest first");
        rows.Single(r => r.Slug == "tw").State.Should().Be("cancelled");
        rows.Single(r => r.Slug == "tw").SupersededBy.Should().Be((Desk + "tw-cancel", "cancel"));
        rows.Single(r => r.Slug == "tw-cancel").State.Should().Be(
            "active", "the cancel's own state is time-based, exactly as the TS productState computes it");
        rows.Single(r => r.Slug == "tw-cancel").SupersededBy.Should().BeNull();
    }

    // ---- supersession by update / upgrade --------------------------------------------------------------

    [Fact]
    public async Task AnUpgrade_RetiresTheWatch_SoTheWidgetCountsWhatTheAlertBarShows()
    {
        var exercise = NorthExercise();
        AddProduct(exercise, "watch", ["north"], T0.AddHours(-1), T0.AddHours(5), "ts-watch", T0.AddHours(-1));
        AddProduct(
            exercise, "warning", ["north"], T0.AddMinutes(-10), T0.AddHours(1), "ts-warning", T0.AddMinutes(-10),
            action: "upgrade", supersedes: "ts-watch");

        var summary = await SummaryAsync(exercise, "north");
        var rows = await RowsAsync(exercise, "north");

        summary.GetProperty("activeAlertCount").GetInt32().Should().Be(1);
        summary.GetProperty("activeWarningCount").GetInt32().Should().Be(1);
        summary.GetProperty("top").GetProperty("permalink").GetString().Should().Be(Desk + "ts-warning");
        rows.Select(r => r.Slug).Should().Equal(["ts-warning", "ts-watch"], "the warning is current, the watch historic");
        rows[1].State.Should().Be("active", "state stays time-based (story 01 vocabulary); supersededBy retires it");
        rows[1].SupersededBy.Should().Be((Desk + "ts-warning", "upgrade"));
        rows[0].SupersededBy.Should().BeNull();
    }

    [Fact]
    public async Task AChain_LeavesOnlyTheLastCurrent()
    {
        var exercise = NorthExercise();
        AddProduct(exercise, "advisory", ["north"], T0.AddHours(-3), T0.AddHours(6), "a", T0.AddHours(-3));
        AddProduct(exercise, "advisory", ["north"], T0.AddHours(-2), T0.AddHours(6), "b", T0.AddHours(-2), action: "update", supersedes: "a");
        AddProduct(exercise, "watch", ["north"], T0.AddHours(-1), T0.AddHours(6), "c", T0.AddHours(-1), action: "upgrade", supersedes: "b");

        var rows = await RowsAsync(exercise, "north");
        var summary = await SummaryAsync(exercise, "north");

        rows.Select(r => (r.Slug, r.SupersededBy)).Should().Equal(
            ("c", null), ("b", (Desk + "c", "upgrade")), ("a", (Desk + "b", "update")));
        summary.GetProperty("activeAlertCount").GetInt32().Should().Be(1);
        summary.GetProperty("top").GetProperty("permalink").GetString().Should().Be(Desk + "c");
    }

    [Fact]
    public async Task ARetractedOrNotYetPublishedSuperseder_SupersedesNothing()
    {
        var exercise = NorthExercise();
        AddProduct(exercise, "watch", ["north"], T0.AddHours(-1), T0.AddHours(5), "watch-1", T0.AddHours(-1));
        AddProduct(
            exercise, "warning", ["north"], T0.AddMinutes(-10), T0.AddHours(1), "retracted-upgrade", T0.AddMinutes(-10),
            action: "upgrade", supersedes: "watch-1", status: ChannelVocabulary.StatusRetracted);
        AddProduct(
            exercise, "watch", ["north"], T0.AddHours(1), T0.AddHours(5), "future-cancel", T0.AddHours(1),
            action: "cancel", supersedes: "watch-1");

        var rows = await RowsAsync(exercise, "north");

        rows.Should().ContainSingle().Which.Should().Be(
            new Row("watch-1", "active", null), "a retracted superseder un-supersedes; one published after now is not visible yet");
        (await SummaryAsync(exercise, "north")).GetProperty("activeAlertCount").GetInt32().Should().Be(1);
    }

    [Fact]
    public async Task AMultiZoneWarning_CancelledFromTheOtherZone_CarriesItsSupersessionOnItsOwnRow()
    {
        var exercise = NorthExercise();
        _harness.AddZone(exercise, "south", sortOrder: 2);
        AddProduct(exercise, "warning", ["north", "south"], T0.AddMinutes(-30), T0.AddHours(2), "wide-warning", T0.AddMinutes(-30));
        AddProduct(
            exercise, "warning", ["south"], T0.AddMinutes(-5), T0.AddMinutes(30), "south-cancel", T0.AddMinutes(-5),
            action: "cancel", supersedes: "wide-warning");

        var north = await RowsAsync(exercise, "north");

        north.Should().ContainSingle("the cancel names only south, so north's list does not hold it").Which.Should().Be(
            new Row("wide-warning", "cancelled", (Desk + "south-cancel", "cancel")),
            "the client cannot see the cancel, so the row itself says it is retired (M-1)");
        (await SummaryAsync(exercise, "north")).GetProperty("activeAlertCount").GetInt32().Should().Be(0);
    }

    // ---- H-2: nothing in effect is starved by a shared window ----------------------------------------

    [Fact]
    public async Task AnOldInEffectWarning_AndItsZonesForecast_SurviveHundredsOfNewerItemsElsewhere()
    {
        var exercise = NorthExercise();
        _harness.AddZone(exercise, "south", sortOrder: 2);
        _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("south", 33), "south-forecast", T0.AddHours(-30));
        AddProduct(exercise, "warning", ["south"], T0.AddHours(-30), T0.AddHours(30), "south-warning", T0.AddHours(-30));
        for (var i = 0; i < 210; i++)
        {
            _harness.AddItem(exercise, Forecast, WeatherReadRows.Forecast("north", 50 + (i % 40)), $"north-forecast-{i}", T0.AddMinutes(-i - 1));
        }

        for (var i = 0; i < 150; i++)
        {
            AddProduct(exercise, "advisory", ["north"], T0.AddHours(-20), T0.AddHours(-10), $"north-old-{i}", T0.AddMinutes(-i - 1));
        }

        var south = await SummaryAsync(exercise, "south");

        south.GetProperty("activeWarningCount").GetInt32().Should().Be(1, "an in-effect product is never dropped by a bound");
        south.GetProperty("top").GetProperty("permalink").GetString().Should().Be(Desk + "south-warning");
        south.GetProperty("conditions").GetProperty("tempF").GetInt32().Should().Be(33, "other zones' forecasts never starve this zone's");
        (await RowsAsync(exercise, "south")).First().Should().Be(new Row("south-warning", "active", null));
    }

    // ---- M-3 / L-1 / L-2 -----------------------------------------------------------------------------

    [Fact]
    public async Task ADescriptorThatThrowsOnOneRow_DropsThatRow_AndNeverFailsTheRead()
    {
        var exercise = NorthExercise();
        AddProduct(exercise, "warning", ["north"], T0.AddMinutes(-20), T0.AddHours(1), "good", T0.AddMinutes(-20));
        var poisoned = WeatherReadRows.Product("watch", ["north"], T0.AddMinutes(-20), T0.AddHours(1));
        poisoned["hazard"] = "other";
        _harness.AddItem(exercise, Product, poisoned, "poisoned", T0.AddMinutes(-10));
        var kinds = new IContentKindDescriptor[] { new ThrowOnHazardOther(new WeatherProductDescriptor()), new ForecastDescriptor() };

        var site = await _harness.Service(exercise, T0, kinds).GetSiteAsync("north");
        var summary = await _harness.Service(exercise, T0, kinds).GetSummaryAsync("north");

        site.Outcome.Should().Be(ContentReadOutcome.Ok);
        summary.Outcome.Should().Be(ContentReadOutcome.Ok);
        Rows(WeatherReadRows.Wire(site.Value!)).Select(r => r.Slug).Should().Equal(["good"], "the throwing row projects to {} and is dropped");
        summary.Value!.ActiveAlertCount.Should().Be(1);
    }

    [Fact]
    public async Task TheProductRow_IsSummaryStateSupersededBy_WithThePayloadInsideTheSummary()
    {
        var exercise = NorthExercise();
        AddProduct(exercise, "warning", ["north"], T0.AddMinutes(-20), T0.AddHours(1), "tw", T0.AddMinutes(-20));

        using var document = JsonDocument.Parse(WeatherReadRows.Wire((await _harness.Service(exercise, T0).GetSiteAsync("north")).Value!));
        var row = document.RootElement.GetProperty("products")[0];

        row.EnumerateObject().Select(p => p.Name).Should().Equal(["summary", "state", "supersededBy"]);
        var payload = row.GetProperty("summary").GetProperty("payload");
        payload.GetProperty("productType").GetString().Should().Be("warning", "summary.payload is the kind's projection, never {}");
        payload.TryGetProperty("delivery", out _).Should().BeFalse();
    }

    [Fact]
    public async Task TwoForecastsPublishedAtTheSameInstant_TheLaterAuthoredOneIsCurrent()
    {
        var exercise = NorthExercise();
        _harness.AddItem(
            exercise, Forecast, WeatherReadRows.Forecast("north", 70), "authored-later", T0.AddHours(-1),
            configure: item => { item.Id = Guid.Parse("ffffffff-0000-0000-0000-000000000000"); item.CreatedScenarioTime = T0.AddHours(-2); });
        _harness.AddItem(
            exercise, Forecast, WeatherReadRows.Forecast("north", 40), "authored-earlier", T0.AddHours(-1),
            configure: item => { item.Id = Guid.Parse("00000000-0000-0000-0000-000000000001"); item.CreatedScenarioTime = T0.AddHours(-3); });

        var site = (await _harness.Service(exercise, T0).GetSiteAsync("north")).Value!;

        site.Conditions!.TempF.Should().Be(70, "at an identical publish instant the later-authored forecast wins, on every provider");
    }

    // ---- helpers -------------------------------------------------------------------------------------

    private Guid NorthExercise()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        return exercise;
    }

    private void AddProduct(
        Guid exercise,
        string type,
        string[] zones,
        DateTimeOffset effective,
        DateTimeOffset expires,
        string slug,
        DateTimeOffset published,
        string action = "new",
        string? supersedes = null,
        string? headline = null,
        string status = ChannelVocabulary.StatusPublished) =>
        _harness.AddItem(
            exercise,
            Product,
            WeatherReadRows.Product(type, zones, effective, expires, action, supersedes is null ? null : Desk + supersedes),
            slug,
            published,
            status,
            headline: headline);

    private async Task<JsonElement> SummaryAsync(Guid exercise, string zone)
    {
        var result = await _harness.Service(exercise, T0).GetSummaryAsync(zone);
        result.Outcome.Should().Be(ContentReadOutcome.Ok);
        return JsonDocument.Parse(WeatherReadRows.Wire(result.Value!)).RootElement.Clone();
    }

    private async Task<List<Row>> RowsAsync(Guid exercise, string zone)
    {
        var result = await _harness.Service(exercise, T0).GetSiteAsync(zone);
        result.Outcome.Should().Be(ContentReadOutcome.Ok);
        return Rows(WeatherReadRows.Wire(result.Value!));
    }

    private static List<Row> Rows(string siteJson)
    {
        using var document = JsonDocument.Parse(siteJson);
        return [.. document.RootElement.GetProperty("products").EnumerateArray().Select(row =>
        {
            (string, string)? by = null;
            if (row.TryGetProperty("supersededBy", out var s) && s.ValueKind == JsonValueKind.Object)
            {
                by = (s.GetProperty("permalink").GetString()!, s.GetProperty("action").GetString()!);
            }

            return new Row(row.GetProperty("summary").GetProperty("slug").GetString()!, row.GetProperty("state").GetString()!, by);
        })];
    }

    private sealed record Row(string Slug, string State, (string Permalink, string Action)? SupersededBy);

    /// <summary>The real product kind, except that it throws for a payload whose hazard is <c>other</c>.</summary>
    private sealed class ThrowOnHazardOther(IContentKindDescriptor inner) : IContentKindDescriptor
    {
        public string Kind => inner.Kind;

        public string ChannelId => inner.ChannelId;

        public string BodyPolicy => inner.BodyPolicy;

        public IReadOnlySet<string> AllowedMediaKinds => inner.AllowedMediaKinds;

        public PublishAlertOptions? DefaultAlertMapping => inner.DefaultAlertMapping;

        public Task<PayloadValidationResult> ValidatePayloadAsync(
            JsonObject payload, PayloadValidationContext context, CancellationToken cancellationToken = default) =>
            inner.ValidatePayloadAsync(payload, context, cancellationToken);

        public JsonObject ProjectPayload(JsonObject payload) =>
            payload["hazard"]?.GetValue<string>() == "other"
                ? throw new InvalidOperationException("projection fault")
                : inner.ProjectPayload(payload);
    }
}

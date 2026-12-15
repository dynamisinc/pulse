namespace Pulse.WebApi.Tests.Features.Weather.Read;

using System;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Read;
using Xunit;

/// <summary>
/// Weather story 03 (#754), review H-2: the row rules and what happens AT each remaining bound (no Docker). The exact
/// product-row rule compares instants as instants; superseders are always loaded; the only bounds left are the site's
/// historic context (<see cref="WeatherReadService.MaxRecentProducts"/>) and the zone's forecast probe
/// (<see cref="WeatherReadService.ForecastProbe"/>), and neither can hide anything in force.
/// </summary>
public sealed class WeatherReadBoundsTests : IDisposable
{
    private const string Desk = "/weather/weather-desk/";

    private static readonly DateTimeOffset T0 = WeatherReadRows.T0; // 2026-12-02T14:00:00Z

    private readonly WeatherReadHarness _harness = new();

    public void Dispose() => _harness.Dispose();

    [Theory]
    [InlineData("2026-12-02T09:30:00-05:00", true)] // 14:30Z: still in effect, though the string sorts before "2026-12-02T14"
    [InlineData("2026-12-02T14:30:00+01:00", false)] // 13:30Z: expired, though the string sorts after "2026-12-02T14:00"
    [InlineData("2026-12-02T14:00:00Z", false)] // at expiry: expired
    [InlineData("2026-12-02T14:00:01Z", true)]
    [InlineData("2026-12-02T08:00:01-06:00", true)] // 14:00:01Z
    [InlineData("not-an-instant", true)] // unreadable: kept (fail safe), dropped later only if it does not project
    public void KeepProductRow_ComparesExpiryAsAnInstant(string expires, bool kept)
    {
        var payload = new JsonObject { ["action"] = "new", ["expiresScenarioTime"] = expires }.ToJsonString();

        WeatherCandidateQueries.KeepProductRow(payload, T0).Should().Be(kept, expires);
    }

    [Theory]
    [InlineData("update")]
    [InlineData("upgrade")]
    [InlineData("cancel")]
    public void KeepProductRow_DropsAnExpiredSuperseder_WhichOnlyTheSupersederStepLoads(string action)
    {
        var payload = new JsonObject { ["action"] = action, ["expiresScenarioTime"] = "2020-01-01T00:00:00Z" }.ToJsonString();

        WeatherCandidateQueries.KeepProductRow(payload, T0).Should().BeFalse(
            "review M-3: an expired superseder is loaded only when it names a loaded product (IsSupersederOf)");
        WeatherCandidateQueries.KeepProductRow(new JsonObject { ["action"] = "new", ["expiresScenarioTime"] = "2020-01-01T00:00:00Z" }.ToJsonString(), T0)
            .Should().BeFalse("an expired first issuance is history, not a candidate of the in-force read");
    }

    [Fact]
    public void KeepProductRow_WithoutAScenarioNow_OrUnreadableJson_KeepsTheRow()
    {
        WeatherCandidateQueries.KeepProductRow("{\"action\":\"new\",\"expiresScenarioTime\":\"2020-01-01T00:00:00Z\"}", null).Should().BeTrue();
        WeatherCandidateQueries.KeepProductRow("not json", T0).Should().BeTrue();
    }

    [Fact]
    public void IsForecastForZone_IsAnExactOrdinalMatchOnTheStoredZoneSlug()
    {
        var north = WeatherReadRows.Forecast("north", 60).ToJsonString();

        WeatherCandidateQueries.IsForecastForZone(north, "north").Should().BeTrue();
        WeatherCandidateQueries.IsForecastForZone(north, "NORTH").Should().BeFalse();
        WeatherCandidateQueries.IsForecastForZone(north, "nort").Should().BeFalse();
        WeatherCandidateQueries.IsForecastForZone("not json", "north").Should().BeFalse();
    }

    [Fact]
    public async Task AtTheHistoryBound_OldExpiredContextDropsOff_ButNothingInForceOrAnyCancelDoes()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        AddProduct(exercise, "warning", T0.AddDays(-2), T0.AddDays(2), "old-in-force", T0.AddDays(-2));
        AddProduct(exercise, "watch", T0.AddDays(-2), T0.AddDays(2), "old-cancelled", T0.AddDays(-2));
        AddProduct(
            exercise, "watch", T0.AddDays(-2).AddMinutes(1), T0.AddDays(-2).AddMinutes(2), "old-cancel", T0.AddDays(-2).AddMinutes(1),
            action: "cancel", supersedes: "old-cancelled");
        AddProduct(exercise, "advisory", T0.AddDays(-3), T0.AddDays(-3).AddHours(1), "old-expired", T0.AddDays(-3));
        for (var i = 0; i < WeatherReadService.MaxRecentProducts; i++)
        {
            AddProduct(exercise, "advisory", T0.AddHours(-30), T0.AddHours(-29), $"recent-expired-{i}", T0.AddMinutes(-i - 1));
        }

        var site = (await _harness.Service(exercise, T0).GetSiteAsync("north")).Value!;
        var summary = (await _harness.Service(exercise, T0).GetSummaryAsync("north")).Value!;

        site.Products[0].Summary.Slug.Should().Be("old-in-force", "an in-force product is never behind a window");
        summary.ActiveWarningCount.Should().Be(1);
        summary.ActiveAlertCount.Should().Be(1, "the cancelled watch stays retired: its long-expired cancel is still loaded");
        site.Products.Select(p => p.Summary.Slug).Should().NotContain(
            ["old-expired", "old-cancelled"], "at the bound, history older than the newest 100 products is context that drops off");
        site.Products.Skip(1).Should().HaveCount(WeatherReadService.MaxHistoricProducts);
    }

    [Fact]
    public async Task AtTheForecastProbeBound_FourUnreadableNewerForecastsFallBack_FiveShowNone()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        _harness.AddItem(exercise, ChannelVocabulary.KindForecast, WeatherReadRows.Forecast("north", 55), "readable", T0.AddHours(-10));
        for (var i = 0; i < WeatherReadService.ForecastProbe - 1; i++)
        {
            AddUnreadableForecast(exercise, $"broken-{i}", T0.AddHours(-i - 1));
        }

        (await _harness.Service(exercise, T0).GetSiteAsync("north")).Value!.Conditions!.TempF.Should().Be(55);

        AddUnreadableForecast(exercise, "broken-last", T0.AddMinutes(-1));

        (await _harness.Service(exercise, T0).GetSiteAsync("north")).Value!.Forecast.Should().BeNull(
            "at the probe bound the zone shows no forecast rather than an older one (unreadable rows cannot be written by the funnel)");
    }

    private void AddUnreadableForecast(Guid exercise, string slug, DateTimeOffset published)
    {
        var broken = WeatherReadRows.Forecast("north", 99);
        broken.Remove("periods");
        _harness.AddItem(exercise, ChannelVocabulary.KindForecast, broken, slug, published);
    }

    private void AddProduct(
        Guid exercise,
        string type,
        DateTimeOffset effective,
        DateTimeOffset expires,
        string slug,
        DateTimeOffset published,
        string action = "new",
        string? supersedes = null) =>
        _harness.AddItem(
            exercise,
            ChannelVocabulary.KindWeatherProduct,
            WeatherReadRows.Product(type, ["north"], effective, expires, action, supersedes is null ? null : Desk + supersedes),
            slug,
            published);
}

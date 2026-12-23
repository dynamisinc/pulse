namespace Pulse.WebApi.Tests.Features.Weather.Read;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
using FluentAssertions;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Read;
using Xunit;

/// <summary>
/// Weather story 03 (#754): the pure "what is true now" rules (no Docker, no I/O). Candidates are built through the REAL kind
/// descriptors' <c>ProjectPayload</c>, exactly as the service builds them.
/// </summary>
public sealed class WeatherSiteResolverTests
{
    private static readonly DateTimeOffset T0 = WeatherReadRows.T0;

    [Fact]
    public void CurrentForecast_IsTheNewestForTheZone_NeverAnotherZones_AndNeverABlend()
    {
        var older = Forecast("north", 60, T0.AddHours(-2));
        var otherZone = Forecast("south", 99, T0.AddHours(-1));
        var newest = Forecast("north", 70, T0.AddMinutes(-30));
        var newestFirst = new[] { newest, otherZone, older };

        var current = WeatherSiteResolver.CurrentForecast(newestFirst, "north");

        current.Should().BeSameAs(newest, "the newest forecast for the zone is current (WX-003)");
        current!.Forecast.Current.TempF.Should().Be(70, "the content is that one forecast's, verbatim: never blended");
        WeatherSiteResolver.CurrentForecast(newestFirst, "harbor").Should().BeNull("a zone with no forecast has none");
    }

    [Fact]
    public void ProductStates_FollowTheStory01Table_AgainstScenarioNow()
    {
        var pending = Product("watch", ["north"], T0.AddHours(1), T0.AddHours(3), T0.AddMinutes(-10), "pending");
        var active = Product("warning", ["north"], T0.AddMinutes(-20), T0.AddMinutes(40), T0.AddMinutes(-20), "active");
        var atExpiry = Product("advisory", ["north"], T0.AddHours(-3), T0, T0.AddHours(-3), "at-expiry");

        var states = WeatherSiteResolver.ResolveStates([pending, active, atExpiry], T0).Select(p => p.State);

        states.Should().Equal("pending", "active", "expired");
    }

    [Fact]
    public void AVisibleCancel_CancelsItsTarget_ByPermalink_WhateverTheTime_AndWhateverZoneItNames()
    {
        var target = Product("warning", ["north"], T0.AddMinutes(-20), T0.AddHours(1), T0.AddMinutes(-20), "tornado-warning");
        var cancel = Product(
            "warning", ["south"], T0.AddMinutes(-5), T0.AddMinutes(30), T0.AddMinutes(-5), "tornado-warning-cancel",
            action: "cancel", supersedesPermalink: target.Source.Permalink);
        var bystander = Product("watch", ["north"], T0.AddMinutes(-20), T0.AddHours(1), T0.AddMinutes(-20), "unrelated");

        var resolved = WeatherSiteResolver.ResolveStates([target, cancel, bystander], T0);

        resolved.Single(p => p.Candidate == target).State.Should().Be("cancelled");
        resolved.Single(p => p.Candidate == cancel).State.Should().Be("active", "the cancel product itself follows the table");
        resolved.Single(p => p.Candidate == bystander).State.Should().Be("active");
        WeatherSiteResolver.ResolveStates([target], T0).Single().State.Should().Be(
            "active", "without the cancel in the visible set (retracted, or published after now) the target is not cancelled");
    }

    [Fact]
    public void AnUnknownScenarioNow_DecidesNoTimeBasedState()
    {
        var target = Product("warning", ["north"], T0.AddHours(1), T0.AddHours(2), T0, "future-warning");
        var expired = Product("watch", ["north"], T0.AddHours(-5), T0.AddHours(-4), T0.AddHours(-5), "old-watch");
        var cancel = Product(
            "warning", ["north"], T0, T0.AddHours(1), T0, "cancel-it", action: "cancel", supersedesPermalink: expired.Source.Permalink);

        var states = WeatherSiteResolver.ResolveStates([target, expired, cancel], scenarioNow: null).Select(p => p.State);

        states.Should().Equal(["active", "cancelled", "active"], "time-based states are never decided against the wall clock (COR-053)");
    }

    [Fact]
    public void SiteOrder_ListsActiveAndPending_BySeverityThenNewest_ThenAtMostTenHistoric_NewestFirst()
    {
        var advisory = Product("advisory", ["north"], T0.AddHours(-1), T0.AddHours(2), T0.AddMinutes(-1), "advisory");
        var oldWarning = Product("warning", ["north"], T0.AddHours(-1), T0.AddHours(2), T0.AddHours(-1), "old-warning");
        var newWarning = Product("warning", ["north"], T0.AddMinutes(-10), T0.AddHours(2), T0.AddMinutes(-10), "new-warning");
        var pendingWatch = Product("watch", ["north"], T0.AddHours(1), T0.AddHours(4), T0.AddMinutes(-2), "pending-watch");
        var historic = Enumerable.Range(1, 12)
            .Select(i => Product("watch", ["north"], T0.AddHours(-20 - i), T0.AddHours(-10 - i), T0.AddHours(-20 - i), $"expired-{i}"))
            .ToList();

        var resolved = WeatherSiteResolver.ResolveStates([advisory, oldWarning, newWarning, pendingWatch, .. historic], T0);
        var order = WeatherSiteResolver.SiteOrder(resolved, WeatherReadService.MaxHistoricProducts)
            .Select(p => p.Candidate.Source.Item.Slug)
            .ToList();

        order.Take(4).Should().Equal("new-warning", "old-warning", "pending-watch", "advisory");
        order.Skip(4).Should().Equal(Enumerable.Range(1, 10).Select(i => $"expired-{i}"), "then the 10 newest expired, newest first");
    }

    [Fact]
    public void ForZone_KeepsOnlyProductsNamingTheZone()
    {
        var both = Product("watch", ["north", "south"], T0, T0.AddHours(1), T0, "both");
        var southOnly = Product("watch", ["south"], T0, T0.AddHours(1), T0, "south-only");

        var north = WeatherSiteResolver.ForZone(WeatherSiteResolver.ResolveStates([both, southOnly], T0), "north");

        north.Should().ContainSingle().Which.Candidate.Should().BeSameAs(both);
    }

    [Fact]
    public void Top_IsTheMostSevereCurrentProduct_AndAPendingWarningOutranksAnActiveWatch()
    {
        // Tom sign-off 2026-12-22: the summary counts pending products (a pending warning already raises the alert bar).
        var pendingWarning = Product("warning", ["north"], T0.AddHours(1), T0.AddHours(2), T0, "pending-warning");
        var activeWatch = Product("watch", ["north"], T0.AddHours(-1), T0.AddHours(2), T0.AddHours(-1), "active-watch");
        var activeAdvisory = Product("advisory", ["north"], T0.AddHours(-1), T0.AddHours(2), T0.AddMinutes(-1), "active-advisory");

        var top = WeatherSiteResolver.Top(WeatherSiteResolver.ResolveStates([pendingWarning, activeAdvisory, activeWatch], T0));
        top!.Candidate.Should().BeSameAs(pendingWarning, "severity ranks first: a pending warning outranks an active watch");
        top.State.Should().Be("pending");

        var watchOnly = WeatherSiteResolver.Top(WeatherSiteResolver.ResolveStates([activeAdvisory, activeWatch], T0));
        watchOnly!.Candidate.Should().BeSameAs(activeWatch, "a watch outranks an advisory");

        var alone = WeatherSiteResolver.Top(WeatherSiteResolver.ResolveStates([pendingWarning], T0));
        alone!.Candidate.Should().BeSameAs(pendingWarning, "a lone pending warning is the top, as it is on the alert bar");
    }

    [Fact]
    public void Top_AtEqualSeverity_RanksActiveAbovePending_EvenWhenThePendingOneIsNewer()
    {
        var activeWarning = Product("warning", ["north"], T0.AddHours(-1), T0.AddHours(2), T0.AddHours(-1), "active-warning");
        var newerPendingWarning = Product("warning", ["north"], T0.AddHours(1), T0.AddHours(3), T0.AddMinutes(-1), "pending-warning");
        var olderActiveWatch = Product("watch", ["north"], T0.AddHours(-3), T0.AddHours(2), T0.AddHours(-3), "older-active-watch");
        var newerPendingWatch = Product("watch", ["north"], T0.AddHours(1), T0.AddHours(3), T0.AddMinutes(-2), "pending-watch");

        WeatherSiteResolver.Top(WeatherSiteResolver.ResolveStates([newerPendingWarning, activeWarning], T0))!
            .Candidate.Should().BeSameAs(activeWarning, "active outranks pending at equal severity, before the newest tie-break");
        WeatherSiteResolver.Top(WeatherSiteResolver.ResolveStates([newerPendingWatch, olderActiveWatch], T0))!
            .Candidate.Should().BeSameAs(olderActiveWatch, "the same rule holds for every product type");
    }

    [Fact]
    public void Top_NeverPicksACancelledProduct_ASupersededProduct_OrACancelNotice()
    {
        var cancelledWarning = Product("warning", ["north"], T0.AddHours(1), T0.AddHours(2), T0.AddHours(-2), "cancelled-warning");
        var cancel = Product(
            "warning", ["north"], T0.AddHours(1), T0.AddHours(2), T0.AddHours(-1), "cancel-notice",
            action: "cancel", supersedesPermalink: cancelledWarning.Source.Permalink);
        var updatedWarning = Product("warning", ["north"], T0.AddHours(1), T0.AddHours(2), T0.AddHours(-2), "updated-warning");
        var update = Product(
            "advisory", ["north"], T0.AddHours(-1), T0.AddHours(2), T0.AddMinutes(-30), "the-update",
            action: "update", supersedesPermalink: updatedWarning.Source.Permalink);

        var resolved = WeatherSiteResolver.ResolveStates([cancelledWarning, cancel, updatedWarning, update], T0);

        resolved.Where(WeatherSiteResolver.IsCurrent).Select(p => p.Candidate).Should().Equal(
            [update], "the cancelled warning, the superseded warning and the cancel notice are never current");
        WeatherSiteResolver.Top(resolved)!.Candidate.Should().BeSameAs(update);
    }

    [Fact]
    public void AProjectionThatDoesNotRead_IsDropped_FailClosed()
    {
        var empty = Candidate(ChannelVocabulary.KindWeatherProduct, [], "corrupt", T0);
        var notAForecast = Candidate(ChannelVocabulary.KindForecast, new JsonObject { ["zoneSlug"] = "north" }, "half", T0);

        WeatherSiteResolver.ReadProduct(empty).Should().BeNull();
        WeatherSiteResolver.ReadForecast(empty).Should().BeNull();
        WeatherSiteResolver.ReadForecast(notAForecast).Should().BeNull("a forecast missing its required blocks never half-renders");
    }

    [Fact]
    public void SeverityRank_IsWarningThenWatchThenAdvisory()
    {
        new[] { "advisory", "warning", "watch" }.OrderBy(WeatherSiteResolver.SeverityRank).Should().Equal("warning", "watch", "advisory");
    }

    private static WeatherForecastCandidate Forecast(string zone, int tempF, DateTimeOffset published) =>
        WeatherSiteResolver.ReadForecast(Candidate(
            ChannelVocabulary.KindForecast,
            new ForecastDescriptor().ProjectPayload(WeatherReadRows.Forecast(zone, tempF)),
            $"forecast-{zone}-{tempF}",
            published))!;

    private static WeatherProductCandidate Product(
        string productType,
        string[] zones,
        DateTimeOffset effective,
        DateTimeOffset expires,
        DateTimeOffset published,
        string slug,
        string action = "new",
        string? supersedesPermalink = null)
    {
        var projected = new WeatherProductDescriptor().ProjectPayload(
            WeatherReadRows.Product(productType, zones, effective, expires, action, supersedesPermalink));
        return WeatherSiteResolver.ReadProduct(Candidate(ChannelVocabulary.KindWeatherProduct, projected, slug, published))
            ?? throw new InvalidOperationException($"product {slug} did not read");
    }

    private static WeatherSiteCandidate Candidate(string kind, JsonObject projected, string slug, DateTimeOffset published)
    {
        var exerciseId = Guid.NewGuid();
        var outlet = WeatherReadRows.Outlet(exerciseId, WeatherReadHarness.OutletSlug);
        var item = WeatherReadRows.Item(exerciseId, outlet.Id, kind, projected, slug, published);
        return new WeatherSiteCandidate(item, outlet, ContentPermalinks.Build("weather", outlet.Slug, slug), published, projected);
    }
}

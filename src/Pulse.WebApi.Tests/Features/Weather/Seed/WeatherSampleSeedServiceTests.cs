namespace Pulse.WebApi.Tests.Features.Weather.Seed;

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Seed;
using Pulse.WebApi.Features.Weather.Timeline;
using Pulse.WebApi.Features.Weather.Zones;
using Pulse.WebApi.Tests.Features.Identity.Staff;
using Pulse.WebApi.Tests.Features.Weather.Delivery;
using Xunit;

/// <summary>
/// Weather story 15 (#766), the scripted-storm sample seed end to end over story 04's <see cref="WeatherDeliveryHarness"/>
/// (no Docker): the REAL funnel, the REAL weather kinds, gates, planner and observer (<c>AddWeather()</c>), the REAL zone
/// service and alert source, and (where it matters) F18's REAL paired poster. These tests do not run the scheduled-publish
/// runner (F05): the seeded rows are checked as scheduled, and the "when it fires" tests publish them through the funnel
/// as the runner does (no options, in scenario-time order). <c>WeatherSampleSeedRunnerTests</c> runs the real runner. Each test
/// names the acceptance criterion it pins.
/// </summary>
public sealed class WeatherSampleSeedServiceTests
{
    private static readonly DateTimeOffset Start = new(2027, 1, 12, 9, 0, 0, TimeSpan.FromHours(-6));
    private static readonly string StartText = "2027-01-12T09:00:00-06:00";

    private readonly Guid _staffUserId = Guid.NewGuid();

    // ---- AC-1 Seed endpoint ------------------------------------------------------------------------------

    [Fact]
    public async Task AC1_ASeed_CreatesTheForecastWatchAndWarning_AsScheduled_AtStartExPlus0_2_3Hours()
    {
        using var harness = Create();

        var result = await SeedAsync(harness, StartText);

        result.Outcome.Should().Be(WeatherTimelineOutcome.Ok, string.Join("; ", result.Errors));
        var seeded = result.Value!;
        seeded.StartScenarioTime.Should().Be(Iso(Start));
        seeded.CreatedCount.Should().Be(3);
        seeded.Items.Select(item => item.Step).Should().Equal("forecast", "watch", "warning");
        seeded.Items.Should().OnlyContain(item => item.Created && item.Status == ChannelVocabulary.StatusScheduled);

        var (forecast, watch, warning) = await ItemsAsync(harness);
        forecast.Kind.Should().Be(ChannelVocabulary.KindForecast);
        forecast.ScheduledScenarioTime.Should().Be(Start, "the StartEx forecast");
        watch.ScheduledScenarioTime.Should().Be(Start.AddHours(2), "the watch at scenario hour 2");
        warning.ScheduledScenarioTime.Should().Be(Start.AddHours(3), "the upgrade at scenario hour 3");
        foreach (var item in new[] { forecast, watch, warning })
        {
            item.Status.Should().Be(ChannelVocabulary.StatusScheduled, "all created as scheduled, never published directly");
            item.PublishedScenarioTime.Should().BeNull();
            item.Origin.Should().Be(ChannelVocabulary.OriginController);
            item.ActingHumanId.Should().Be(_staffUserId.ToString(), "the staff session's human, never a request value");
            item.OutletId.Should().Be(harness.OutletId, "the exercise's Weather Desk outlet");
        }
    }

    [Fact]
    public async Task AC1_TheForecast_IsPartlyCloudyAtStartEx()
    {
        using var harness = Create();
        await SeedAsync(harness, StartText);

        var (forecast, _, _) = await ItemsAsync(harness);

        var payload = Payload(forecast);
        payload["current"]!["conditionCode"]!.GetValue<string>().Should().Be("partly_cloudy");
        payload["current"]!["condition"]!.GetValue<string>().Should().Be("Partly Cloudy");
        Instant(payload["current"]!["observedScenarioTime"]).Should().Be(Start, "observed at StartEx, in scenario time");
        payload["zoneSlug"]!.GetValue<string>().Should().Be("kestrel-county-north", "the exercise's default zone");
    }

    [Fact]
    public async Task AC1_TheWarning_UpgradesTheScheduledWatch_WithIbwText_AndAnEmptyImagerySlot()
    {
        using var harness = Create();
        var seeded = (await SeedAsync(harness, StartText)).Value!;

        var (_, watch, warning) = await ItemsAsync(harness);

        var watchPayload = Payload(watch);
        watchPayload["productType"]!.GetValue<string>().Should().Be("watch");
        watchPayload["hazard"]!.GetValue<string>().Should().Be("severe_thunderstorm");
        watchPayload["action"]!.GetValue<string>().Should().Be("new");
        Instant(watchPayload["effectiveScenarioTime"]).Should().Be(Start.AddHours(2));

        var payload = Payload(warning);
        payload["productType"]!.GetValue<string>().Should().Be("warning");
        payload["hazard"]!.GetValue<string>().Should().Be("severe_thunderstorm");
        payload["action"]!.GetValue<string>().Should().Be("upgrade");
        payload["supersedesContentId"]!.GetValue<string>().Should().Be(watch.Id.ToString(), "the warning supersedes the watch");
        payload["supersedesPermalink"]!.GetValue<string>().Should().Be(
            $"/weather/weather-desk/{watch.Slug}", "stamped by validation from the watch it will retire");
        Instant(payload["effectiveScenarioTime"]).Should().Be(Start.AddHours(3));
        Instant(payload["expiresScenarioTime"]).Should().BeAfter(Start.AddHours(3));
        foreach (var field in new[] { "what", "where", "when", "impacts" })
        {
            payload["ibw"]![field]!.GetValue<string>().Should().NotBeNullOrWhiteSpace("the IBW block is filled in ({0})", field);
        }

        payload["ibw"]!["where"]!.GetValue<string>().Should().Be("Zone kestrel-county-north.", "the zone's own name");
        warning.HeroMediaId.Should().BeNull("no stock radar image exists to attach; the slot is the planner's");
        seeded.Notes.Should().Contain(WeatherSampleSeedService.ImageryNote, "the imagery placeholder is named for the planner");
    }

    [Fact]
    public async Task AC1_AnExerciseWithNoZone_GetsTheDefaultZone_ThroughTheZoneService()
    {
        using var harness = Create();
        await DeleteAllZonesAsync(harness);

        var seeded = (await SeedAsync(harness, StartText)).Value!;

        seeded.Zone.Should().BeEquivalentTo(new WeatherSampleSeedZoneDto { Slug = "kestrel-county", Name = "Kestrel County", Created = true });
        using (var scope = harness.InA())
        {
            var zone = await scope.Db.WeatherZones.AsNoTracking().SingleAsync();
            zone.Slug.Should().Be("kestrel-county");
            zone.IsDefault.Should().BeTrue("the exercise's only zone is its default");
        }

        var (forecast, watch, warning) = await ItemsAsync(harness);
        Payload(forecast)["zoneSlug"]!.GetValue<string>().Should().Be("kestrel-county");
        Payload(watch)["zoneSlugs"]!.AsArray().Select(node => node!.GetValue<string>()).Should().Equal("kestrel-county");
        warning.Headline.Should().Be("Severe Thunderstorm Warning for Kestrel County");

        var zoneEvent = (await harness.EventsAsync()).Should().ContainSingle(e => e.EventType == "weather_zone_changed").Which;
        zoneEvent.Actor.ActingHumanId.Should().Be(_staffUserId.ToString(), "the zone service's own event, with the acting human");
    }

    [Fact]
    public async Task AC1_ADeletedZoneHoldingTheDefaultSlug_IsSkipped_ForTheNextSlug()
    {
        using var harness = Create();
        await DeleteAllZonesAsync(harness);
        using (var scope = harness.InA())
        {
            scope.Db.WeatherZones.Add(new WeatherZone
            {
                Id = Guid.NewGuid(), ExerciseId = harness.ExerciseId, Slug = "kestrel-county", Name = "Old", Kind = "county",
                Version = 1, DeletedAt = DateTimeOffset.UtcNow,
            });
            await scope.Db.SaveChangesAsync();
        }

        var seeded = (await SeedAsync(harness, StartText)).Value!;

        seeded.Zone!.Slug.Should().Be("kestrel-county-2", "a deleted zone keeps its slug reserved (XC-010)");
        seeded.CreatedCount.Should().Be(3);
    }

    [Fact]
    public async Task AC1_AnExistingDefaultZone_IsUsed_AndNoZoneIsCreated()
    {
        using var harness = Create();
        using (var scope = harness.InA())
        {
            // Make the third fixture zone the default (the zone service normally does this; one flag is enough here).
            foreach (var zone in await scope.Db.WeatherZones.ToListAsync())
            {
                zone.IsDefault = zone.Slug == "harbor-point";
            }

            await scope.Db.SaveChangesAsync();
        }

        var seeded = (await SeedAsync(harness, StartText)).Value!;

        seeded.Zone.Should().BeEquivalentTo(new WeatherSampleSeedZoneDto { Slug = "harbor-point", Name = "Zone harbor-point", Created = false });
        (await harness.EventsAsync()).Should().NotContain(e => e.EventType == "weather_zone_changed");
        var (forecast, _, _) = await ItemsAsync(harness);
        Payload(forecast)["zoneSlug"]!.GetValue<string>().Should().Be("harbor-point");
    }

    [Fact]
    public async Task AC1_WithNoStart_TheScriptStartsAtScenarioNow_TruncatedToTheMinute_NeverTheWallClock()
    {
        using var harness = Create();
        harness.Jump(TimeSpan.FromMinutes(37));

        var seeded = (await SeedAsync(harness, startScenarioTime: null)).Value!;

        var expected = WeatherDeliveryHarness.ScenarioStart.AddMinutes(37);
        Instant(JsonValue.Create(seeded.StartScenarioTime)).Should().Be(expected, "the exercise clock's scenario now");
        var (forecast, watch, _) = await ItemsAsync(harness);
        forecast.ScheduledScenarioTime.Should().Be(expected);
        watch.ScheduledScenarioTime.Should().Be(expected.AddHours(2));
    }

    [Fact]
    public async Task AC1_WithNoStart_AndNoScenarioTime_Is400_AndWritesNothing()
    {
        using var harness = Create();
        var unstarted = Guid.NewGuid();
        using (var scope = harness.In(unstarted))
        {
            scope.Db.Exercises.Add(new Exercise
            {
                Id = unstarted, OrganizationId = Organization.DefaultOrganizationId, Name = "Not started", TimeZone = "UTC", Status = "build",
            });
            await scope.Db.SaveChangesAsync();
        }

        var result = await SeedAsync(harness, startScenarioTime: null, exerciseId: unstarted);

        result.Outcome.Should().Be(WeatherTimelineOutcome.Invalid);
        result.Errors.Should().Equal(WeatherSampleSeedService.NoStartMessage);
        using var read = harness.In(unstarted);
        (await read.Db.ContentItems.CountAsync()).Should().Be(0);
    }

    [Theory]
    [InlineData("2027-01-12T09:00:00")]
    [InlineData("tomorrow")]
    [InlineData("2027-01-12")]
    public async Task AC1_AMalformedStart_Is400(string start)
    {
        using var harness = Create();

        var result = await SeedAsync(harness, start);

        result.Outcome.Should().Be(WeatherTimelineOutcome.Invalid);
        result.Errors.Should().Equal(WeatherSampleSeedService.StartFormatMessage);
    }

    [Fact]
    public async Task AC1_NoEnabledWeatherOutlet_Is409_WithReadableText()
    {
        using var harness = Create();
        using (var scope = harness.InA())
        {
            (await scope.Db.Outlets.SingleAsync(outlet => outlet.Id == harness.OutletId)).Enabled = false;
            await scope.Db.SaveChangesAsync();
        }

        var result = await SeedAsync(harness, StartText);

        result.Outcome.Should().Be(WeatherTimelineOutcome.Conflict);
        result.Errors.Should().Equal(WeatherSampleSeedService.NoOutletMessage);
    }

    // ---- AC-2 Idempotent and fictional -------------------------------------------------------------------

    [Fact]
    public async Task AC2_ASecondRun_CreatesNothing_AndReportsTheSameItems()
    {
        using var harness = Create();
        var first = (await SeedAsync(harness, StartText)).Value!;

        var second = await SeedAsync(harness, "2027-02-01T09:00:00Z");
        var third = (await SeedAsync(harness, startScenarioTime: null)).Value!;

        second.Outcome.Should().Be(WeatherTimelineOutcome.Ok);
        second.Value!.CreatedCount.Should().Be(0);
        second.Value.StartScenarioTime.Should().Be(first.StartScenarioTime, "a rerun keeps the start the script was laid out from (W-3)");
        second.Value.Notes.Should().Equal(WeatherSampleSeedService.StartKeptNote(first.StartScenarioTime));
        third.StartScenarioTime.Should().Be(first.StartScenarioTime, "no start on a rerun is the existing script's start, never scenario now");
        third.Notes.Should().BeEmpty();
        second.Value.Items.Select(item => item.Id).Should().Equal(first.Items.Select(item => item.Id));
        second.Value.Items.Should().OnlyContain(item => !item.Created);
        second.Value.Items.Select(item => item.ScheduledScenarioTime).Should().Equal(
            first.Items.Select(item => item.ScheduledScenarioTime), "an existing item is reported, never rescheduled");
        using var scope = harness.InA();
        (await scope.Db.ContentItems.CountAsync()).Should().Be(3, "no duplicates");
        (await scope.Db.ContentItems.Select(item => item.ExternalSource).Distinct().ToListAsync()).Should().Equal(
            WeatherSampleScript.ExternalSource);
        WeatherSampleScript.ExternalSource.Should().Be("pulse-sample").And.NotBe("cadence");
        (await scope.Db.ContentItems.Select(item => item.ExternalRef).ToListAsync()).Should().BeEquivalentTo(
            [WeatherSampleScript.ForecastRef, WeatherSampleScript.WatchRef, WeatherSampleScript.WarningRef]);
    }

    [Fact]
    public async Task AC2_APlannersDelete_Stands_OnARerun()
    {
        using var harness = Create();
        var first = (await SeedAsync(harness, StartText)).Value!;
        var forecastId = Guid.Parse(first.Items[0].Id);
        using (var scope = harness.InA())
        {
            (await scope.Funnel.SoftDeleteAsync(forecastId, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var second = (await SeedAsync(harness, StartText)).Value!;

        second.CreatedCount.Should().Be(0, "a deleted sample item keeps its key (the funnel's unique key counts deleted rows)");
        second.Items[0].Deleted.Should().BeTrue();
        second.Items[0].Id.Should().Be(forecastId.ToString());
    }

    [Fact]
    public async Task AC2_APartialRun_IsCompletedByRunningAgain_LinkingTheWarningToTheExistingWatch()
    {
        using var harness = Create();
        Guid watchId;
        using (var scope = harness.InA())
        {
            // An earlier run that stopped after the watch: the forecast and the scheduled watch exist, the warning does not.
            var caller = WeatherDeliveryHarness.Controller;
            var forecast = await scope.Funnel.CreateDraftAsync(
                WeatherSampleScript.Forecast(harness.OutletId, "kestrel-county-north", "Kestrel County (North)", Start), caller);
            await scope.Funnel.ScheduleAsync(Guid.Parse(forecast.Item!.Id), StartText, null, caller);
            var watch = await scope.Funnel.CreateDraftAsync(
                WeatherSampleScript.Watch(harness.OutletId, "kestrel-county-north", "Kestrel County (North)", Start), caller);
            watchId = Guid.Parse(watch.Item!.Id);
            (await scope.Funnel.ScheduleAsync(watchId, Iso(Start.AddHours(2)), null, caller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var second = (await SeedAsync(harness, StartText)).Value!;

        second.CreatedCount.Should().Be(1);
        second.Items.Select(item => item.Created).Should().Equal(false, false, true);
        var (_, _, warning) = await ItemsAsync(harness);
        Payload(warning)["supersedesContentId"]!.GetValue<string>().Should().Be(watchId.ToString(), "linked to the existing watch");
        warning.ScheduledScenarioTime.Should().Be(Start.AddHours(3));
    }

    [Fact]
    public async Task AC2_ADraftAHalfFinishedRunLeftUnscheduled_IsScheduledOnTheRerun_AndTheWarningIsLinkedToIt()
    {
        using var harness = Create();
        Guid watchId;
        using (var scope = harness.InA())
        {
            // An earlier run that stopped between creating the watch and scheduling it.
            var caller = WeatherDeliveryHarness.Controller;
            var forecast = await scope.Funnel.CreateDraftAsync(
                WeatherSampleScript.Forecast(harness.OutletId, "kestrel-county-north", "Kestrel County (North)", Start), caller);
            await scope.Funnel.ScheduleAsync(Guid.Parse(forecast.Item!.Id), StartText, null, caller);
            var watch = await scope.Funnel.CreateDraftAsync(
                WeatherSampleScript.Watch(harness.OutletId, "kestrel-county-north", "Kestrel County (North)", Start), caller);
            watchId = Guid.Parse(watch.Item!.Id);
        }

        var second = (await SeedAsync(harness, startScenarioTime: null)).Value!;

        second.StartScenarioTime.Should().Be(Iso(Start), "the start comes from the existing forecast");
        second.Items.Select(item => item.Created).Should().Equal(false, false, true);
        second.Items[1].Status.Should().Be(ChannelVocabulary.StatusScheduled);
        second.Notes.Should().Contain(WeatherSampleSeedService.StrandedNote("watch"));
        var (_, storedWatch, warning) = await ItemsAsync(harness);
        storedWatch.Id.Should().Be(watchId, "the stranded draft is finished, never duplicated");
        storedWatch.Status.Should().Be(ChannelVocabulary.StatusScheduled);
        storedWatch.ScheduledScenarioTime.Should().Be(Start.AddHours(2));
        Payload(warning)["supersedesContentId"]!.GetValue<string>().Should().Be(watchId.ToString());
        warning.ScheduledScenarioTime.Should().Be(Start.AddHours(3));
    }

    [Fact]
    public async Task AC2_ADraftAPlannerEdited_IsLeftAlone_AndTheWarningIsSkippedWithANote_NotA409()
    {
        using var harness = Create();
        using (var scope = harness.InA())
        {
            var caller = WeatherDeliveryHarness.Controller;
            var forecast = await scope.Funnel.CreateDraftAsync(
                WeatherSampleScript.Forecast(harness.OutletId, "kestrel-county-north", "Kestrel County (North)", Start), caller);
            await scope.Funnel.ScheduleAsync(Guid.Parse(forecast.Item!.Id), StartText, null, caller);
            var watch = await scope.Funnel.CreateDraftAsync(
                WeatherSampleScript.Watch(harness.OutletId, "kestrel-county-north", "Kestrel County (North)", Start), caller);
            var watchId = Guid.Parse(watch.Item!.Id);

            // The planner scheduled and then unscheduled it: a draft again, but no longer at its creation version.
            await scope.Funnel.ScheduleAsync(watchId, Iso(Start.AddHours(2)), null, caller);
            (await scope.Funnel.UnscheduleAsync(watchId, caller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var second = await SeedAsync(harness, startScenarioTime: null);

        second.Outcome.Should().Be(WeatherTimelineOutcome.Ok, string.Join("; ", second.Errors));
        second.Value!.Items.Select(item => item.Step).Should().Equal("forecast", "watch");
        second.Value.Items[1].Status.Should().Be(ChannelVocabulary.StatusDraft, "the planner's unschedule stands");
        second.Value.Notes.Should().Contain(WeatherSampleSeedService.WarningSkippedNote);
        (await AllItemsAsync(harness)).Should().NotContain(item => item.ExternalRef == WeatherSampleScript.WarningRef);
    }

    [Fact]
    public async Task AC2_ADeletedWatch_SkipsTheWarningWithANote_NotA409()
    {
        using var harness = Create();
        using (var scope = harness.InA())
        {
            var caller = WeatherDeliveryHarness.Controller;
            var forecast = await scope.Funnel.CreateDraftAsync(
                WeatherSampleScript.Forecast(harness.OutletId, "kestrel-county-north", "Kestrel County (North)", Start), caller);
            await scope.Funnel.ScheduleAsync(Guid.Parse(forecast.Item!.Id), StartText, null, caller);
            var watch = await scope.Funnel.CreateDraftAsync(
                WeatherSampleScript.Watch(harness.OutletId, "kestrel-county-north", "Kestrel County (North)", Start), caller);
            var watchId = Guid.Parse(watch.Item!.Id);
            await scope.Funnel.ScheduleAsync(watchId, Iso(Start.AddHours(2)), null, caller);
            (await scope.Funnel.SoftDeleteAsync(watchId, caller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var second = await SeedAsync(harness, StartText);

        second.Outcome.Should().Be(WeatherTimelineOutcome.Ok, string.Join("; ", second.Errors));
        second.Value!.CreatedCount.Should().Be(0);
        second.Value.Items[1].Deleted.Should().BeTrue("the planner's delete stands");
        second.Value.Notes.Should().Equal(WeatherSampleSeedService.WarningSkippedNote);
        (await AllItemsAsync(harness)).Should().NotContain(item => item.ExternalRef == WeatherSampleScript.WarningRef);
    }

    [Fact]
    public async Task AC2_AWatchMovedToHour3_GetsTheWarningAnHourAfterIt_NeverATie()
    {
        using var harness = Create();
        using (var scope = harness.InA())
        {
            var caller = WeatherDeliveryHarness.Controller;
            var forecast = await scope.Funnel.CreateDraftAsync(
                WeatherSampleScript.Forecast(harness.OutletId, "kestrel-county-north", "Kestrel County (North)", Start), caller);
            await scope.Funnel.ScheduleAsync(Guid.Parse(forecast.Item!.Id), StartText, null, caller);
            var watch = await scope.Funnel.CreateDraftAsync(
                WeatherSampleScript.Watch(harness.OutletId, "kestrel-county-north", "Kestrel County (North)", Start), caller);
            await scope.Funnel.ScheduleAsync(Guid.Parse(watch.Item!.Id), Iso(Start.AddHours(3)), null, caller);
        }

        var second = (await SeedAsync(harness, startScenarioTime: null)).Value!;

        var (_, storedWatch, warning) = await ItemsAsync(harness);
        storedWatch.ScheduledScenarioTime.Should().Be(Start.AddHours(3), "the planner's time stands");
        warning.ScheduledScenarioTime.Should().Be(
            Start.AddHours(4), "the runner goes in scheduled order with ties in id order, so a tie could fire the warning first");
        second.Notes.Should().Contain(WeatherSampleSeedService.WarningNudgedNote(Iso(Start.AddHours(4))));
    }

    [Fact]
    public async Task AC2_AllThreeExisting_AfterTheWatchMoved_AreReportedAsTheyAre_WithNoNotes()
    {
        using var harness = Create();
        await SeedAsync(harness, StartText);
        var (_, watch, warning) = await ItemsAsync(harness);
        using (var scope = harness.InA())
        {
            // A planner moves the scheduled watch to hour 3 (unschedule, then schedule again).
            (await scope.Funnel.UnscheduleAsync(watch.Id, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
            (await scope.Funnel.ScheduleAsync(watch.Id, Iso(Start.AddHours(3)), null, WeatherDeliveryHarness.Controller))
                .Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var second = (await SeedAsync(harness, startScenarioTime: null)).Value!;

        (await harness.ItemAsync(warning.Id)).ScheduledScenarioTime.Should().Be(Start.AddHours(3), "an existing warning is left alone");
        second.Items[2].ScheduledScenarioTime.Should().Be(Iso(Start.AddHours(3)));
        second.Notes.Should().BeEmpty("the nudge and retitle notes describe a warning this run wrote; this run wrote none");
    }

    [Fact]
    public async Task AC2_ALostRace_WhoseWatchTheWinnerHasNotScheduledYet_SaysAnotherRunIsInProgress()
    {
        using var harness = Create(extra: services => services.Replace(ServiceDescriptor.Scoped<IContentPublishService>(provider =>
            new WinnerCreatesFirstFunnel(ActivatorUtilities.CreateInstance<ContentPublishService>(provider), WeatherSampleScript.WatchRef))));

        var result = await SeedAsync(harness, StartText);

        result.Outcome.Should().Be(WeatherTimelineOutcome.Ok, string.Join("; ", result.Errors));
        result.Value!.Items.Select(item => item.Step).Should().Equal("forecast", "watch");
        result.Value.Items[1].Created.Should().BeFalse("the other run created it");
        result.Value.Notes.Should().Contain(WeatherSampleSeedService.InProgressNote)
            .And.NotContain(WeatherSampleSeedService.WarningSkippedNote, "the watch was not deleted, unscheduled or retracted");

        var rerun = (await SeedAsync(harness, startScenarioTime: null)).Value!;
        rerun.Items.Select(item => item.Step).Should().Equal(["forecast", "watch", "warning"], "running again finishes it");
        rerun.StartScenarioTime.Should().Be(Iso(Start));
    }

    [Fact]
    public async Task AC2_TheRerunStart_SurvivesTheForecastPublishing_WhichKeepsItsScheduledTime()
    {
        using var harness = Create();
        var first = (await SeedAsync(harness, StartText)).Value!;
        var (forecast, _, _) = await ItemsAsync(harness);

        (await harness.PublishAsync(forecast.Id)).Outcome.Should().Be(ContentPublishOutcome.Ok, "what the runner does at StartEx");
        (await harness.ItemAsync(forecast.Id)).ScheduledScenarioTime.Should().Be(
            Start, "publish keeps ScheduledScenarioTime (main and F05; only an unschedule or a failed run clears it)");

        (await SeedAsync(harness, startScenarioTime: null)).Value!.StartScenarioTime.Should().Be(first.StartScenarioTime);
    }

    [Fact]
    public async Task AC2_TheRerunStart_FallsBackToTheWatch_WhenTheForecastLostItsScheduledTime()
    {
        using var harness = Create();
        var first = (await SeedAsync(harness, StartText)).Value!;
        var (forecast, _, _) = await ItemsAsync(harness);
        using (var scope = harness.InA())
        {
            // An unschedule clears the time, as F05 does when a scheduled publish is refused.
            (await scope.Funnel.UnscheduleAsync(forecast.Id, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var second = (await SeedAsync(harness, startScenarioTime: null)).Value!;

        second.StartScenarioTime.Should().Be(first.StartScenarioTime, "the watch's time less two hours");
    }

    [Fact]
    public async Task AC2_AWarningAConcurrentRunCreatedFirst_GetsNoNudgeOrRetitleNote_FromThisRun()
    {
        // Gate 2 L-1: reaches the note rule with a warning this run did not write (the lost race), the watch moved to hour 3.
        using var harness = Create(extra: services => services.Replace(ServiceDescriptor.Scoped<IContentPublishService>(provider =>
            new WinnerCreatesFirstFunnel(ActivatorUtilities.CreateInstance<ContentPublishService>(provider), WeatherSampleScript.WarningRef))));
        await EarlierRunAsync(harness, Start, watchAt: Start.AddHours(3));

        var result = await SeedAsync(harness, startScenarioTime: null);

        result.Outcome.Should().Be(WeatherTimelineOutcome.Ok, string.Join("; ", result.Errors));
        result.Value!.Items[2].Created.Should().BeFalse("the other run created it");
        result.Value.Notes.Should().NotContain(WeatherSampleSeedService.WarningNudgedNote(Iso(Start.AddHours(4))))
            .And.NotContain(WeatherSampleSeedService.RetitleNote, "this run did not write the warning's schedule");
    }

    [Fact]
    public async Task AC2_ARerunAfterTheWarningsHourHasPassed_CreatesNoStaleWarning_AndSaysWhy()
    {
        // Gate 2 CR-1: a warning scheduled in the past goes out at once, already expired, and would retire the in-force watch.
        using var harness = Create();
        var start = WeatherDeliveryHarness.ScenarioStart;
        await EarlierRunAsync(harness, start, watchAt: start.AddHours(2));
        harness.Jump(TimeSpan.FromHours(4)); // the script's warning would run 3h to 4h

        var second = (await SeedAsync(harness, startScenarioTime: null)).Value!;

        second.StartScenarioTime.Should().Be(Iso(start), "the start is still the forecast's");
        second.Notes.Should().Equal(WeatherSampleSeedService.WarningTooLateNote);
        (await AllItemsAsync(harness)).Should().NotContain(item => item.ExternalRef == WeatherSampleScript.WarningRef);
    }

    [Fact]
    public async Task AC2_AStrandedWarning_IsScheduledAtItsOwnStoredEffectiveTime()
    {
        using var harness = Create();
        var (_, warningId) = await EarlierRunAsync(
            harness, Start, watchAt: Start.AddHours(2), strandedWarningAt: Start.AddHours(3).AddMinutes(30));

        var second = (await SeedAsync(harness, startScenarioTime: null)).Value!;

        var warning = await harness.ItemAsync(warningId!.Value);
        warning.Status.Should().Be(ChannelVocabulary.StatusScheduled);
        warning.ScheduledScenarioTime.Should().Be(Start.AddHours(3).AddMinutes(30), "its stored effective time, not the anchor's hour 3");
        second.Notes.Should().Contain(WeatherSampleSeedService.StrandedNote("warning"));
    }

    [Theory]
    [InlineData("delete")]
    [InlineData("unschedule")]
    public async Task AC2_AStrandedWarning_WithAWatchNoLongerScheduled_IsLeftAsADraft_WithTheSkipNote(string planner)
    {
        // Gate 2 M-1: the skip rule covers a stranded warning, not only a missing one.
        using var harness = Create();
        var (watchId, warningId) = await EarlierRunAsync(
            harness, Start, watchAt: Start.AddHours(2), strandedWarningAt: Start.AddHours(3));
        using (var scope = harness.InA())
        {
            var undone = planner == "delete"
                ? await scope.Funnel.SoftDeleteAsync(watchId, WeatherDeliveryHarness.Controller)
                : await scope.Funnel.UnscheduleAsync(watchId, WeatherDeliveryHarness.Controller);
            undone.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", undone.Errors));
        }

        var second = (await SeedAsync(harness, startScenarioTime: null)).Value!;

        second.Notes.Should().Contain(WeatherSampleSeedService.WarningSkippedNote);
        second.Items[2].Status.Should().Be(ChannelVocabulary.StatusDraft);
        var warning = await harness.ItemAsync(warningId!.Value);
        warning.Status.Should().Be(ChannelVocabulary.StatusDraft, "left as the draft it is");
        warning.ScheduledScenarioTime.Should().BeNull();
    }

    [Fact]
    public async Task AC2_AStrandedWarning_NotAfterAWatchThePlannerMovedLater_IsLeftAsADraft_WithANote()
    {
        // Gate 3 L-1: the runner goes in scheduled order, so a warning at or before its still-scheduled watch would be held.
        using var harness = Create();
        var (_, warningId) = await EarlierRunAsync(harness, Start, watchAt: Start.AddHours(4), strandedWarningAt: Start.AddHours(3));

        var second = (await SeedAsync(harness, startScenarioTime: null)).Value!;

        second.Notes.Should().Contain(WeatherSampleSeedService.StrandedWarningHeldNote);
        var warning = await harness.ItemAsync(warningId!.Value);
        warning.Status.Should().Be(ChannelVocabulary.StatusDraft, "left as the draft it is");
        warning.ScheduledScenarioTime.Should().BeNull();
    }

    [Fact]
    public async Task AC2_AStrandedWarning_ThatHasAlreadyExpired_IsLeftAsADraft_WithANote()
    {
        using var harness = Create();
        var start = WeatherDeliveryHarness.ScenarioStart;
        var (_, warningId) = await EarlierRunAsync(harness, start, watchAt: start.AddHours(2), strandedWarningAt: start.AddHours(3));
        harness.Jump(TimeSpan.FromHours(5));

        var second = (await SeedAsync(harness, startScenarioTime: null)).Value!;

        second.Notes.Should().Contain(WeatherSampleSeedService.StrandedWarningHeldNote);
        (await harness.ItemAsync(warningId!.Value)).Status.Should().Be(ChannelVocabulary.StatusDraft);
    }

    [Fact]
    public async Task AC2_TheRerunStart_FallsBackToTheWarning_WhenTheForecastAndWatchLostTheirScheduledTimes()
    {
        // Gate 2 L-2: the last link of the anchor chain (the warning's time less three hours).
        using var harness = Create();
        var first = (await SeedAsync(harness, StartText)).Value!;
        var (forecast, watch, _) = await ItemsAsync(harness);
        using (var scope = harness.InA())
        {
            (await scope.Funnel.UnscheduleAsync(forecast.Id, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
            (await scope.Funnel.UnscheduleAsync(watch.Id, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        (await SeedAsync(harness, startScenarioTime: null)).Value!.StartScenarioTime.Should().Be(first.StartScenarioTime);
    }

    [Fact]
    public async Task AC2_EverySeededName_ZoneAndString_IsFictional_AndPassesTheNwsScan()
    {
        using var harness = Create();
        await DeleteAllZonesAsync(harness);
        await SeedAsync(harness, StartText);

        string text;
        using (var scope = harness.InA())
        {
            var items = await scope.Db.ContentItems.AsNoTracking().ToListAsync();
            var zones = await scope.Db.WeatherZones.AsNoTracking().ToListAsync();
            text = string.Join(
                "\n",
                items.SelectMany(item => new[] { item.Headline, item.Dek, item.BodyHtml, item.PayloadJson, item.Slug })
                    .Concat(zones.SelectMany(zone => new[] { zone.Slug, zone.Name })));
        }

        // The story 14 guard is not built yet; this is the frontend fixtures' scan (fixtures.test.ts) plus absolute URLs.
        var banned = new[]
        {
            new Regex("National Weather Service", RegexOptions.IgnoreCase),
            new Regex(@"\bNWS\b"),
            new Regex(@"\bNOAA\b", RegexOptions.IgnoreCase),
            new Regex(@"weather\.gov", RegexOptions.IgnoreCase),
            new Regex(@"\bWFO\b"),
            new Regex(@"\bFIPS\b", RegexOptions.IgnoreCase),
            new Regex(@"\bVTEC\b", RegexOptions.IgnoreCase),
            new Regex(@"\bSAME\b"),
            new Regex(@"\b\d{5}\b"),
            new Regex(@"https?://", RegexOptions.IgnoreCase),
        };
        foreach (var pattern in banned)
        {
            text.Should().NotMatchRegex(pattern.ToString(), "the sample must stay fictional (WX-001): {0}", pattern);
        }

        text.Should().Contain("Kestrel County", "the fixtures' fictional county");

        // H-1: a body is the narrative only, as in the contract fixtures; story 07's ProductText builds the "...headline..."
        // line, the PRECAUTIONARY/PREPAREDNESS section and the && / $$ terminators from the stored fields.
        foreach (var body in (await AllItemsAsync(harness)).Select(item => item.BodyHtml))
        {
            body.Should().NotContain("&&").And.NotContain("$$").And.NotContain("PRECAUTIONARY");
            body.Should().NotStartWith("...", "the page adds the headline line");
        }
    }

    // ---- AC-3 Delivery defaults --------------------------------------------------------------------------

    [Fact]
    public async Task AC3_TheWatchAndWarning_CarryStory04sDeliveryDefaults_AndTheWarningsAlertIsForcedOn()
    {
        using var harness = Create();
        await SeedAsync(harness, StartText);
        var (forecast, watch, warning) = await ItemsAsync(harness);

        foreach (var product in new[] { watch, warning })
        {
            var delivery = Payload(product)["delivery"]!;
            delivery["raiseAlert"]!.GetValue<bool>().Should().BeTrue("story 04: alert on for watch and warning");
            delivery["post"]!["enabled"]!.GetValue<bool>().Should().BeTrue("Q2: the @WeatherDesk post is checked for watch/warning");
            delivery["post"]!["text"].Should().BeNull("the headline verbatim");
        }

        Payload(forecast).ContainsKey("delivery").Should().BeFalse("a forecast has no delivery block");
        using var scope = harness.InA();
        var descriptor = scope.Services.GetServices<IContentKindDescriptor>().OfType<WeatherProductDescriptor>().Single();
        descriptor.ResolvePublishOptions(warning)!.Alert!.Severity.Should().Be("emergency", "a warning always raises the emergency band");
        descriptor.ResolvePublishOptions(watch)!.Alert!.Severity.Should().Be("advisory");
    }

    [Fact]
    public async Task AC3_NothingPublishes_UntilTheScheduleFires()
    {
        using var harness = Create(realPoster: true);

        await SeedAsync(harness, startScenarioTime: null);

        (await harness.AlertsAsync()).Should().BeEmpty("nothing has been published");
        (await harness.PostsAsync()).Should().BeEmpty();
        (await harness.EventsAsync()).Should().NotContain(e => e.EventType == ChannelTelemetryEventTypes.ContentPublished);
        harness.Broadcaster.Published.Should().BeEmpty("no participant push for a scheduled item");
    }

    [Fact]
    public async Task AC3_WhenTheScriptFires_TheWarningRetiresTheWatch_RaisesTheEmergencyAlert_AndPostsAsWeatherDesk()
    {
        using var harness = Create(realPoster: true);
        await SeedAsync(harness, startScenarioTime: null); // StartEx = scenario now
        var (forecast, watch, warning) = await ItemsAsync(harness);

        // What the F05 runner does: publish each due item, with no options, in scenario-time order.
        (await harness.PublishAsync(forecast.Id)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        harness.Jump(TimeSpan.FromHours(2));
        (await harness.PublishAsync(watch.Id)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        (await harness.ActiveAlertsForAsync(watch.Id)).Should().ContainSingle().Which.Severity.Should().Be("advisory");
        harness.Jump(TimeSpan.FromHours(1));
        var fired = await harness.PublishAsync(warning.Id);

        fired.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", fired.Errors));
        var alert = (await harness.ActiveAlertsForAsync(warning.Id)).Should().ContainSingle().Which;
        alert.Severity.Should().Be("emergency");
        alert.Headline.Should().Be(warning.Headline, "the alert carries the headline verbatim");
        (await harness.ActiveAlertsForAsync(watch.Id)).Should().BeEmpty("the upgrade retires the watch's alert (story 04 lifecycle)");

        var posts = await harness.PostsAsync();
        posts.Should().HaveCount(2, "one @WeatherDesk post for the watch and one for the warning");
        posts.Should().OnlyContain(post => post.AuthorPersonaId == harness.WeatherDeskPersonaId);
        posts.Should().ContainSingle(post => post.Body.StartsWith(warning.Headline + "\n", StringComparison.Ordinal));
        (await harness.ItemAsync(warning.Id)).PairedPostId.Should().NotBeNull();
    }

    [Fact]
    public async Task AC3_ANudgedWarning_IsInForceWhenItFires_RaisesItsAlert_AndTakesOverFromTheWatch()
    {
        // Gate 2 CR-1: the nudged warning is built effective from when it is scheduled, not from the script's hour 3.
        using var harness = Create();
        var start = WeatherDeliveryHarness.ScenarioStart;
        var (watchId, _) = await EarlierRunAsync(harness, start, watchAt: start.AddHours(3));
        await SeedAsync(harness, startScenarioTime: null);
        var (_, _, warning) = await ItemsAsync(harness);
        warning.ScheduledScenarioTime.Should().Be(start.AddHours(4));
        Instant(Payload(warning)["effectiveScenarioTime"]).Should().Be(start.AddHours(4));
        Instant(Payload(warning)["expiresScenarioTime"]).Should().Be(start.AddHours(5));

        harness.Jump(TimeSpan.FromHours(3));
        (await harness.PublishAsync(watchId)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        (await harness.ActiveAlertsForAsync(watchId)).Should().ContainSingle();
        harness.Jump(TimeSpan.FromHours(1));
        var fired = await harness.PublishAsync(warning.Id);

        fired.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", fired.Errors));
        (await harness.ActiveAlertsForAsync(warning.Id)).Should().ContainSingle("in force when it goes out, so it raises its alert")
            .Which.Severity.Should().Be("emergency");
        (await harness.ActiveAlertsForAsync(watchId)).Should().BeEmpty("the watch's alert moves to the warning");
    }

    [Fact]
    public async Task AC3_TheWarningCannotGoOut_BeforeTheWatch_ItIsHeld_WithReadableText()
    {
        using var harness = Create();
        await SeedAsync(harness, startScenarioTime: null);
        var (_, watch, warning) = await ItemsAsync(harness);

        var early = await harness.PublishAsync(warning.Id);

        early.Outcome.Should().Be(ContentPublishOutcome.Held);
        early.Errors.Should().Equal(WeatherSupersessionPublishGate.NotPublishedMessage);
        (await harness.ItemAsync(warning.Id)).Status.Should().Be(ChannelVocabulary.StatusScheduled, "state unchanged");
        (await harness.AlertsAsync()).Should().BeEmpty();

        (await harness.PublishAsync(watch.Id)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        (await harness.PublishAsync(warning.Id)).Outcome.Should().Be(ContentPublishOutcome.Ok, "once the watch is out, the chain is real");
    }

    [Fact]
    public async Task AC3_ARenamedWatch_HoldsTheWarning_UntilItIsSavedAgain_WhichReLinksIt()
    {
        using var harness = Create();
        var seeded = (await SeedAsync(harness, startScenarioTime: null)).Value!;
        var (_, watch, warning) = await ItemsAsync(harness);
        var staffWatch = await StaffViewAsync(harness, watch.Id);

        // W-1: the planner is told up front (the relink at publish is a logged follow-up).
        seeded.Notes.Should().Contain(WeatherSampleSeedService.RetitleNote);

        // A planner retitles the scheduled watch: its slug (and so its permalink) moves until it is first published.
        using (var scope = harness.InA())
        {
            var renamed = await scope.Funnel.UpdateDraftAsync(
                watch.Id, EditOf(staffWatch, "Severe Thunderstorm Watch for Kestrel County until 9 PM"), WeatherDeliveryHarness.Controller);
            renamed.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", renamed.Errors));
        }

        (await harness.PublishAsync(watch.Id)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        var held = await harness.PublishAsync(warning.Id);
        held.Outcome.Should().Be(ContentPublishOutcome.Held);
        held.Errors.Should().Equal(WeatherSupersessionPublishGate.RelinkMessage);

        var staffWarning = await StaffViewAsync(harness, warning.Id);
        using (var scope = harness.InA())
        {
            var resaved = await scope.Funnel.UpdateDraftAsync(warning.Id, EditOf(staffWarning, staffWarning.Headline), WeatherDeliveryHarness.Controller);
            resaved.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", resaved.Errors));
        }

        var relinked = await harness.ItemAsync(warning.Id);
        var renamedWatch = await harness.ItemAsync(watch.Id);
        Payload(relinked)["supersedesPermalink"]!.GetValue<string>().Should().Be($"/weather/weather-desk/{renamedWatch.Slug}");
        (await harness.PublishAsync(warning.Id)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        (await harness.ActiveAlertsForAsync(watch.Id)).Should().BeEmpty("the re-linked upgrade retires the watch");
    }

    // ---- AC-4 Auth, isolation, telemetry -------------------------------------------------------------------

    [Fact]
    public async Task AC4_TheFunnelsScheduleEvents_CarryTheActingHuman_AndTheSeedAddsNoEventOfItsOwn()
    {
        using var harness = Create();

        await SeedAsync(harness, StartText);

        var events = await harness.EventsAsync();
        events.Select(e => e.EventType).Should().OnlyContain(type => type == "content_scheduled",
            "drafts emit nothing in F04; each schedule emits one content_scheduled (the default zone already existed)");
        events.Should().HaveCount(3);
        events.Should().OnlyContain(e => e.Actor.ActingHumanId == _staffUserId.ToString());
        events.Select(e => e.Target!.EntityId).Should().BeEquivalentTo((await AllItemsAsync(harness)).Select(item => item.Id.ToString()));
    }

    [Fact]
    public async Task AC4_NoScope_OrNoStaffSession_Is401_FailClosed_AndWritesNothing()
    {
        using var harness = Create();

        (await SeedAsync(harness, StartText, exerciseId: Guid.Empty)).Outcome.Should().Be(WeatherTimelineOutcome.Unauthorized);
        (await SeedAsync(harness, StartText, staffPresent: false)).Outcome.Should().Be(WeatherTimelineOutcome.Unauthorized);

        (await AllItemsAsync(harness)).Should().BeEmpty();
    }

    [Fact]
    public async Task AC4_ASeed_StaysInItsExercise_AndAnotherExercisesSampleNeverCountsAsSeeded()
    {
        using var harness = Create();

        var inB = (await SeedAsync(harness, StartText, exerciseId: harness.OtherExerciseId)).Value!;
        var inA = (await SeedAsync(harness, StartText)).Value!;

        inB.CreatedCount.Should().Be(3);
        inA.CreatedCount.Should().Be(3, "B's pulse-sample keys are invisible to A (COR-001)");
        inA.Items.Select(item => item.Id).Should().NotIntersectWith(inB.Items.Select(item => item.Id));
        var (_, watchA, warningA) = await ItemsAsync(harness);
        Payload(warningA)["supersedesContentId"]!.GetValue<string>().Should().Be(watchA.Id.ToString(), "A's warning names A's watch");
        using var scopeB = harness.In(harness.OtherExerciseId);
        (await scopeB.Db.ContentItems.CountAsync()).Should().Be(3, "B sees only its own three");
        (await scopeB.Db.ContentItems.AnyAsync(item => item.OutletId == harness.OutletId)).Should().BeFalse();
    }

    // ---- Fit with weather 13: the zone-delete guard ------------------------------------------------------------

    [Fact]
    public async Task Story13Fit_TheSeededZone_CannotBeDeleted_WhileTheScheduledWatchAndWarningUseIt()
    {
        using var harness = Create();
        await DeleteAllZonesAsync(harness);
        await SeedAsync(harness, StartText);

        using var scope = harness.InA();
        var zone = await scope.Db.WeatherZones.AsNoTracking().SingleAsync();
        var refused = await scope.Services.GetRequiredService<WeatherZoneService>().DeleteAsync(zone.Id, zone.Version);

        refused.Outcome.Should().Be(WeatherZoneOutcome.Conflict);
        refused.InForceCount.Should().Be(2, "the scheduled watch and warning (the forecast does not block, story 13)");
    }

    // ---- helpers --------------------------------------------------------------------------------------------

    private WeatherDeliveryHarness Create(bool realPoster = false, Action<IServiceCollection>? extra = null) => WeatherDeliveryHarness.Create(
        realPoster: realPoster,
        configure: services =>
        {
            services.AddScoped<ICurrentStaffSessionAccessor>(provider => new StubCurrentStaffSessionAccessor(
                    provider.GetRequiredService<StaffPresence>().Present
                        ? new CurrentStaffSession { SessionId = Guid.NewGuid(), StaffUserId = _staffUserId }
                        : null))
                .AddScoped<StaffPresence>();
            extra?.Invoke(services);
        });

    private static async Task<WeatherTimelineResult<WeatherSampleSeedDto>> SeedAsync(
        WeatherDeliveryHarness harness, string? startScenarioTime, Guid? exerciseId = null, bool staffPresent = true)
    {
        using var scope = harness.In(exerciseId ?? harness.ExerciseId);
        scope.Services.GetRequiredService<StaffPresence>().Present = staffPresent;
        var seed = scope.Services.GetRequiredService<WeatherSampleSeedService>();
        return await seed.SeedAsync(new WeatherSampleSeedRequest { StartScenarioTime = startScenarioTime });
    }

    /// <summary>
    /// An earlier run's leftovers, through the funnel: the forecast scheduled at <paramref name="start"/>, the watch scheduled
    /// at <paramref name="watchAt"/>, and, when <paramref name="strandedWarningAt"/> is given, a warning draft effective then
    /// that was never scheduled (version 1).
    /// </summary>
    private static async Task<(Guid WatchId, Guid? WarningId)> EarlierRunAsync(
        WeatherDeliveryHarness harness, DateTimeOffset start, DateTimeOffset watchAt, DateTimeOffset? strandedWarningAt = null)
    {
        const string ZoneSlug = "kestrel-county-north";
        const string ZoneName = "Kestrel County (North)";
        using var scope = harness.InA();
        var caller = WeatherDeliveryHarness.Controller;
        var forecast = await scope.Funnel.CreateDraftAsync(WeatherSampleScript.Forecast(harness.OutletId, ZoneSlug, ZoneName, start), caller);
        (await scope.Funnel.ScheduleAsync(Guid.Parse(forecast.Item!.Id), Iso(start), null, caller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        var watch = await scope.Funnel.CreateDraftAsync(WeatherSampleScript.Watch(harness.OutletId, ZoneSlug, ZoneName, start), caller);
        var watchId = Guid.Parse(watch.Item!.Id);
        (await scope.Funnel.ScheduleAsync(watchId, Iso(watchAt), null, caller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        if (strandedWarningAt is not { } warningAt)
        {
            return (watchId, null);
        }

        var warning = await scope.Funnel.CreateDraftAsync(
            WeatherSampleScript.Warning(harness.OutletId, ZoneSlug, ZoneName, warningAt, watchId), caller);
        warning.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", warning.Errors));
        return (watchId, Guid.Parse(warning.Item!.Id));
    }

    private static async Task<List<ContentItem>> AllItemsAsync(WeatherDeliveryHarness harness)
    {
        using var scope = harness.InA();
        return await scope.Db.IncludingSoftDeleted<ContentItem>().AsNoTracking().ToListAsync();
    }

    private static async Task<(ContentItem Forecast, ContentItem Watch, ContentItem Warning)> ItemsAsync(WeatherDeliveryHarness harness)
    {
        var items = await AllItemsAsync(harness);
        return (
            items.Single(item => item.ExternalRef == WeatherSampleScript.ForecastRef),
            items.Single(item => item.ExternalRef == WeatherSampleScript.WatchRef),
            items.Single(item => item.ExternalRef == WeatherSampleScript.WarningRef));
    }

    private static async Task DeleteAllZonesAsync(WeatherDeliveryHarness harness)
    {
        using var scope = harness.InA();
        scope.Db.WeatherZones.RemoveRange(await scope.Db.WeatherZones.ToListAsync()); // soft delete (XC-010)
        await scope.Db.SaveChangesAsync();
    }

    private static async Task<ChannelContentStaffDto> StaffViewAsync(WeatherDeliveryHarness harness, Guid id)
    {
        using var scope = harness.InA();
        var projector = scope.Services.GetRequiredService<Pulse.WebApi.Features.Channels.Content.Publish.ContentProjector>();
        return await projector.ToStaffAsync(await scope.Db.ContentItems.AsNoTracking().SingleAsync(item => item.Id == id));
    }

    private static ContentWriteRequest EditOf(ChannelContentStaffDto item, string headline) => new()
    {
        Kind = item.Kind,
        OutletId = item.Outlet.Id,
        Headline = headline,
        BodyHtml = item.BodyHtml,
        Payload = item.Payload.DeepClone().AsObject(),
        Version = item.Version,
    };

    private static JsonObject Payload(ContentItem item) => JsonNode.Parse(item.PayloadJson)!.AsObject();

    private static DateTimeOffset Instant(JsonNode? node) =>
        DateTimeOffset.Parse(node!.GetValue<string>(), CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind);

    private static string Iso(DateTimeOffset value) => value.ToString("O", CultureInfo.InvariantCulture);

    /// <summary>
    /// The lost race: when this run creates the item keyed <paramref name="externalRef"/>, another run has just created it (and
    /// not scheduled it yet), so this run's create is refused on the key and the seed reads the winner's item back.
    /// </summary>
    private sealed class WinnerCreatesFirstFunnel(IContentPublishService inner, string externalRef) : IContentPublishService
    {
        private bool _raced;

        public async Task<ContentPublishResult> CreateDraftAsync(
            ContentWriteRequest request, ContentCaller caller, CancellationToken cancellationToken = default)
        {
            if (!_raced && request.ExternalRef == externalRef)
            {
                _raced = true;
                (await inner.CreateDraftAsync(request, caller, cancellationToken)).Outcome.Should().Be(ContentPublishOutcome.Ok);
            }

            return await inner.CreateDraftAsync(request, caller, cancellationToken);
        }

        public Task<ContentPublishResult> UpdateDraftAsync(
            Guid id, ContentWriteRequest request, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.UpdateDraftAsync(id, request, caller, cancellationToken);

        public Task<ContentPublishResult> UpdateDraftAsync(
            Guid id,
            ContentWriteRequest request,
            ContentCaller caller,
            DraftUpdateOptions? options,
            CancellationToken cancellationToken = default) =>
            inner.UpdateDraftAsync(id, request, caller, options, cancellationToken);

        public Task<ContentPublishResult> PublishAsync(
            Guid id, PublishOptions? options, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.PublishAsync(id, options, caller, cancellationToken);

        public Task<ContentPublishResult> ScheduleAsync(
            Guid id, string scenarioTime, PublishOptions? options, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.ScheduleAsync(id, scenarioTime, options, caller, cancellationToken);

        public Task<ContentPublishResult> UnscheduleAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.UnscheduleAsync(id, caller, cancellationToken);

        public Task<ContentPublishResult> RetractAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.RetractAsync(id, caller, cancellationToken);

        public Task<ContentPublishResult> RestoreAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.RestoreAsync(id, caller, cancellationToken);

        public Task<ContentPublishResult> ReviseAsync(
            Guid id, ReviseOptions options, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.ReviseAsync(id, options, caller, cancellationToken);

        public Task<ContentPublishResult> SoftDeleteAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
            inner.SoftDeleteAsync(id, caller, cancellationToken);

        public Task<ContentPublishResult> SoftDeleteAsync(
            Guid id, ContentCaller caller, SoftDeleteOptions? options, CancellationToken cancellationToken = default) =>
            inner.SoftDeleteAsync(id, caller, options, cancellationToken);
    }

    /// <summary>Whether the scope's caller has a staff session (a participant or anonymous caller has none).</summary>
    private sealed class StaffPresence
    {
        public bool Present { get; set; } = true;
    }
}

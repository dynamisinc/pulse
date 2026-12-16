namespace Pulse.WebApi.Tests.Features.Weather.Timeline;

using System;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Weather;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Timeline;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Identity.Staff;
using Xunit;

/// <summary>
/// Weather story 05 (#756), the issue-update helper end to end over the REAL funnel (<see cref="FunnelHarness"/>, in-memory,
/// Docker-free) with <c>AddWeather()</c>'s REAL weather descriptors, zone catalog and helper: the original is authored and
/// published through the funnel exactly as the console would, so every draft the helper builds is proven to pass story 01's
/// validation. Each test names the acceptance criterion it pins.
/// </summary>
public sealed class WeatherIssueUpdateServiceTests : IDisposable
{
    private static readonly DateTimeOffset Start = new(2026, 12, 2, 14, 0, 0, TimeSpan.Zero);
    private static readonly Guid StaffUserId = Guid.NewGuid();

    private readonly StaffHolder _staff = new();
    private readonly FunnelHarness _funnel;
    private readonly Guid _weatherOutletId;
    private readonly Guid _otherWeatherOutletId;

    public WeatherIssueUpdateServiceTests()
    {
        _funnel = FunnelHarness.Create(services =>
        {
            services.AddWeather();
            services.AddScoped<ICurrentStaffSessionAccessor>(_ => new StubCurrentStaffSessionAccessor(
                _staff.Present ? new CurrentStaffSession { SessionId = Guid.NewGuid(), StaffUserId = StaffUserId } : null));
        });

        // Production wires AddWeather()'s publish gate through DI; the harness supplies its gate list explicitly (Gate 1 M-1).
        _funnel.Gates.Add(new WeatherWarningIbwPublishGate());
        _weatherOutletId = SeedWeather(_funnel.ExerciseId);
        _otherWeatherOutletId = SeedWeather(_funnel.OtherExerciseId);
        _funnel.Clock.Start(_funnel.ExerciseId, Start, TimeZoneInfo.Utc);
        _funnel.Clock.Start(_funnel.OtherExerciseId, Start, TimeZoneInfo.Utc);
    }

    public void Dispose() => _funnel.Dispose();

    // ---- AC-3 Issue-update helper: the pre-fill ---------------------------------------------------------

    [Fact]
    public async Task AC3_UpgradeOfAWatch_CreatesAWarningDraft_PreFilledFromTheOriginal_AndNeverPublishes()
    {
        var watch = await PublishedAsync(Product("watch", ibw: true));

        var result = await IssueAsync(watch, "upgrade");

        result.Outcome.Should().Be(WeatherTimelineOutcome.Ok, string.Join("; ", result.Errors));
        var draft = result.Value!;
        draft.Status.Should().Be(ChannelVocabulary.StatusDraft, "the helper creates a draft and never publishes");
        draft.Kind.Should().Be(ChannelVocabulary.KindWeatherProduct);
        draft.Headline.Should().Be("Tornado Watch for Kestrel County");
        draft.Payload["productType"]!.GetValue<string>().Should().Be("warning");
        draft.Payload["action"]!.GetValue<string>().Should().Be("upgrade");
        draft.Payload["hazard"]!.GetValue<string>().Should().Be("tornado");
        draft.Payload["supersedesContentId"]!.GetValue<string>().Should().Be(watch.ToString());
        draft.Payload["supersedesPermalink"]!.GetValue<string>().Should().Be("/weather/weather-desk/tornado-watch-for-kestrel-county",
            "the funnel's validation stamps the permalink of the product it names");
        draft.Payload["zoneSlugs"]!.AsArray().Select(n => n!.GetValue<string>()).Should().Equal("kestrel-county-north", "kestrel-county-south");
        draft.Payload["ibw"]!["what"]!.GetValue<string>().Should().Be("Radar-indicated rotation.");
        draft.Payload["delivery"]!["raiseAlert"]!.GetValue<bool>().Should().BeTrue();

        var original = await ItemAsync(watch);
        original.Status.Should().Be(ChannelVocabulary.StatusPublished, "the original is untouched");
        original.Version.Should().Be(2, "created (1) then published (2); the helper writes nothing to it");
    }

    [Fact]
    public async Task AC3_Update_KeepsTheTypeAndBody_AndIsEffectiveFromScenarioNow()
    {
        var advisory = await PublishedAsync(Product("advisory"));
        _funnel.Clock.Start(_funnel.ExerciseId, Start.AddMinutes(30), TimeZoneInfo.Utc);

        var draft = (await IssueAsync(advisory, "update")).Value!;

        draft.Payload["productType"]!.GetValue<string>().Should().Be("advisory");
        draft.Payload["action"]!.GetValue<string>().Should().Be("update");
        draft.BodyHtml.Should().Be("Funnel clouds possible.");
        DateTimeOffset.Parse(draft.Payload["effectiveScenarioTime"]!.GetValue<string>(), System.Globalization.CultureInfo.InvariantCulture)
            .Should().Be(Start.AddMinutes(30), "scenario now, never the wall clock");
        draft.Payload["expiresScenarioTime"]!.GetValue<string>().Should().Be("2026-12-02T19:00:00Z", "the original's expiry, still ahead");
    }

    [Fact]
    public async Task AC3_CancelOfAWarning_KeepsItsIbw_SeedsTheCancelledBody_AndRaisesNoAlert()
    {
        var warning = await PublishedAsync(Product("warning", ibw: true));

        var result = await IssueAsync(warning, "cancel");

        result.Outcome.Should().Be(WeatherTimelineOutcome.Ok, string.Join("; ", result.Errors));
        var draft = result.Value!;
        draft.Payload["ibw"].Should().NotBeNull("the contract requires the IBW on every warning, so a warning cancel keeps it");
        draft.Payload["action"]!.GetValue<string>().Should().Be("cancel");
        draft.BodyHtml.Should().Be(WeatherFollowUpDraft.CancelledBody);
        draft.Payload["delivery"]!["raiseAlert"]!.GetValue<bool>().Should().BeFalse("a cancel clears the earlier alert and raises none");
    }

    [Fact]
    public async Task AC3_CancelOfAWatch_ClearsTheIbw()
    {
        var watch = await PublishedAsync(Product("watch", ibw: true));

        var draft = (await IssueAsync(watch, "cancel")).Value!;

        draft.Payload["ibw"].Should().BeNull();
        draft.BodyHtml.Should().Be(WeatherFollowUpDraft.CancelledBody);
    }

    [Fact]
    public async Task AC3_UpgradeOfAWatchWithNoIbw_IsAWarningDraftToFillIn_WhosePublishIsHeldUntilTheIbwIsFilled()
    {
        var watch = await PublishedAsync(Product("watch"));

        var result = await IssueAsync(watch, "upgrade");

        // Tom's decision (Gate 1 M-1): a warning needs its IBW at publish, not on a draft.
        result.Outcome.Should().Be(WeatherTimelineOutcome.Ok, string.Join("; ", result.Errors));
        var draft = result.Value!;
        draft.Status.Should().Be(ChannelVocabulary.StatusDraft);
        draft.Payload["productType"]!.GetValue<string>().Should().Be("warning");
        draft.Payload["ibw"].Should().BeNull("the helper does not invent an IBW; the controller fills it in");
        var id = Guid.Parse(draft.Id);

        using (var scope = _funnel.InA())
        {
            var publish = await scope.Funnel.PublishAsync(id, null, FunnelHarness.Controller);
            publish.Outcome.Should().Be(ContentPublishOutcome.Held);
            publish.Errors.Should().Equal(WeatherWarningIbwPublishGate.PublishMessage);
            var schedule = await scope.Funnel.ScheduleAsync(id, "2026-12-02T16:00:00Z", null, FunnelHarness.Controller);
            schedule.Outcome.Should().Be(ContentPublishOutcome.Held);
            schedule.Errors.Should().Equal(WeatherWarningIbwPublishGate.ScheduleMessage);
        }

        (await ItemAsync(id)).Status.Should().Be(ChannelVocabulary.StatusDraft, "a held publish changes nothing");

        var filled = draft.Payload.DeepClone().AsObject();
        filled["ibw"] = Ibw();
        using (var scope = _funnel.InA())
        {
            var update = await scope.Funnel.UpdateDraftAsync(
                id,
                new ContentWriteRequest
                {
                    Kind = ChannelVocabulary.KindWeatherProduct,
                    OutletId = _weatherOutletId.ToString(),
                    Headline = draft.Headline,
                    BodyHtml = draft.BodyHtml,
                    Payload = filled,
                    Version = draft.Version,
                },
                FunnelHarness.Controller);
            update.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", update.Errors));
        }

        await PublishAsync(id);
        (await ItemAsync(id)).Status.Should().Be(ChannelVocabulary.StatusPublished, "with its IBW filled in, the warning goes out");
    }

    [Fact]
    public async Task AC3_UpdateOrUpgradeOfAPendingProduct_KeepsItsLaterStart_ACancelStartsNow()
    {
        var pending = Product("watch", ibw: true);
        pending["effectiveScenarioTime"] = "2026-12-02T16:00:00Z";
        var watch = await PublishedAsync(pending);

        var update = (await IssueAsync(watch, "update")).Value!;
        var upgrade = (await IssueAsync(watch, "upgrade")).Value!;
        var cancel = (await IssueAsync(watch, "cancel")).Value!;

        Instant(update.Payload["effectiveScenarioTime"]).Should().Be(new DateTimeOffset(2026, 12, 2, 16, 0, 0, TimeSpan.Zero),
            "a follow-up never starts a pending product early (Gate 1 L-3)");
        Instant(upgrade.Payload["effectiveScenarioTime"]).Should().Be(new DateTimeOffset(2026, 12, 2, 16, 0, 0, TimeSpan.Zero));
        Instant(cancel.Payload["effectiveScenarioTime"]).Should().BeBefore(new DateTimeOffset(2026, 12, 2, 16, 0, 0, TimeSpan.Zero),
            "a cancel takes effect at scenario now");
    }

    // ---- AC-3 invalid transitions are 409 ---------------------------------------------------------------

    [Fact]
    public async Task AC3_UpgradeOfAWarning_Is409()
    {
        var warning = await PublishedAsync(Product("warning", ibw: true));

        var result = await IssueAsync(warning, "upgrade");

        result.Outcome.Should().Be(WeatherTimelineOutcome.Conflict);
        result.Errors.Should().Equal(WeatherIssueUpdateService.UpgradeWarningMessage);
    }

    [Fact]
    public async Task AC3_AnyActionOnAnExpiredProduct_Is409()
    {
        var watch = await PublishedAsync(Product("watch"));
        _funnel.Clock.Start(_funnel.ExerciseId, Start.AddHours(6), TimeZoneInfo.Utc);

        foreach (var action in new[] { "update", "upgrade", "cancel" })
        {
            var result = await IssueAsync(watch, action);
            result.Outcome.Should().Be(WeatherTimelineOutcome.Conflict, action);
            result.Errors.Should().Equal(WeatherIssueUpdateService.ExpiredMessage);
        }
    }

    [Fact]
    public async Task AC3_AnyActionOnACancelledProduct_Is409_AndOnTheCancelNoticeItself()
    {
        var watch = await PublishedAsync(Product("watch"));
        var cancel = (await IssueAsync(watch, "cancel")).Value!;
        await PublishAsync(Guid.Parse(cancel.Id));

        foreach (var action in new[] { "update", "upgrade", "cancel" })
        {
            (await IssueAsync(watch, action)).Errors.Should().Equal(WeatherIssueUpdateService.CancelledMessage);
            (await IssueAsync(Guid.Parse(cancel.Id), action)).Errors.Should().Equal(WeatherIssueUpdateService.CancelNoticeMessage);
        }
    }

    [Fact]
    public async Task AC3_AnyActionOnARetractedOrUnpublishedProduct_Is409()
    {
        var retracted = await PublishedAsync(Product("watch"));
        using (var scope = _funnel.InA())
        {
            (await scope.Funnel.RetractAsync(retracted, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var draft = await CreateAsync(Product("watch"), "Draft watch");

        var onRetracted = await IssueAsync(retracted, "update");
        onRetracted.Outcome.Should().Be(WeatherTimelineOutcome.Conflict);
        onRetracted.Errors.Should().Equal(WeatherIssueUpdateService.RetractedMessage);
        (await IssueAsync(draft, "update")).Errors.Should().Equal(WeatherIssueUpdateService.NotPublishedMessage);
    }

    [Fact]
    public async Task AC3_ACancelOrUpgradeOfAProductAnUpdateHasReplaced_Is409_FollowUpTheCurrentOne()
    {
        var watch = await PublishedAsync(Product("watch", ibw: true));
        var update = Guid.Parse((await IssueAsync(watch, "update")).Value!.Id);
        await PublishAsync(update);

        foreach (var action in new[] { "cancel", "upgrade", "update" })
        {
            var result = await IssueAsync(watch, action);
            result.Outcome.Should().Be(WeatherTimelineOutcome.Conflict, action);
            result.Errors.Should().Equal(WeatherIssueUpdateService.ReplacedMessage);
        }

        (await IssueAsync(update, "cancel")).Outcome.Should().Be(WeatherTimelineOutcome.Ok, "the current product is the one to follow up");
    }

    [Fact]
    public async Task AC3_AnUnpublishedFollowUp_DoesNotReplaceTheOriginal()
    {
        var watch = await PublishedAsync(Product("watch", ibw: true));
        (await IssueAsync(watch, "update")).Outcome.Should().Be(WeatherTimelineOutcome.Ok);

        (await IssueAsync(watch, "cancel")).Outcome.Should().Be(WeatherTimelineOutcome.Ok, "a draft update retires nothing (D-03-2)");
    }

    [Fact]
    public async Task AC3_AProductAheadOfTheScenarioClock_Is409()
    {
        var watch = await PublishedAsync(Product("watch"));
        _funnel.Clock.Start(_funnel.ExerciseId, Start.AddMinutes(-30), TimeZoneInfo.Utc); // a backward jump

        foreach (var action in new[] { "update", "upgrade", "cancel" })
        {
            var result = await IssueAsync(watch, action);
            result.Outcome.Should().Be(WeatherTimelineOutcome.Conflict, action);
            result.Errors.Should().Equal(WeatherIssueUpdateService.AheadOfClockMessage);
        }

        (await WeatherItemCountAsync()).Should().Be(1, "nothing was drafted");
    }

    [Fact]
    public async Task AC3_AnUpdateInADisabledOutlet_RetiresNothing()
    {
        var watch = await PublishedAsync(Product("watch", ibw: true));
        var stormDesk = AddWeatherOutlet(_funnel.ExerciseId, "storm-desk");
        var update = Product("watch", ibw: true);
        update["action"] = "update";
        update["supersedesContentId"] = watch.ToString();
        await PublishedAsync(update, outletId: stormDesk, headline: "Tornado Watch update");
        using (var scope = _funnel.InA())
        {
            (await scope.Db.Outlets.SingleAsync(outlet => outlet.Id == stormDesk)).Enabled = false;
            await scope.Db.SaveChangesAsync();
        }

        var result = await IssueAsync(watch, "cancel");

        result.Outcome.Should().Be(WeatherTimelineOutcome.Ok,
            "the site does not read a disabled outlet, so its update retires nothing and the original is still current (Gate 1 M-3)");
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("new")]
    [InlineData("Upgrade")]
    public async Task AC3_AMissingOrUnknownAction_Is400(string? action)
    {
        var watch = await PublishedAsync(Product("watch"));

        var result = await IssueAsync(watch, action);

        result.Outcome.Should().Be(WeatherTimelineOutcome.Invalid);
        result.Errors.Should().Equal(WeatherIssueUpdateService.ActionMessage);
    }

    // ---- AC-5 isolation and identity --------------------------------------------------------------------

    [Fact]
    public async Task AC5_AnotherExercisesProduct_IsTheSame404AsAnUnknownOrDeletedOrNonProductId()
    {
        var mine = await PublishedAsync(Product("watch"));
        var theirs = await PublishedAsync(Product("watch"), _funnel.OtherExerciseId, _otherWeatherOutletId);
        var deleted = await PublishedAsync(Product("advisory"), headline: "Doomed advisory");
        using (var scope = _funnel.InA())
        {
            (await scope.Funnel.SoftDeleteAsync(deleted, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var unknown = await IssueAsync(Guid.NewGuid(), "update");
        unknown.Outcome.Should().Be(WeatherTimelineOutcome.NotFound);
        unknown.Errors.Should().Equal(WeatherTimelineResult.NotFoundMessage);
        (await IssueAsync(theirs, "update")).Should().BeEquivalentTo(unknown, "another exercise's id answers exactly like an unknown one (XC-001)");
        (await IssueAsync(deleted, "update")).Should().BeEquivalentTo(unknown);
        (await IssueAsync(Guid.Parse((await _funnel.CreateAsync()).Id), "update")).Should().BeEquivalentTo(unknown, "a news article is not a weather product");

        using var b = _funnel.In(_funnel.OtherExerciseId);
        (await b.Db.ContentItems.CountAsync()).Should().Be(1, "nothing was drafted into B");
        (await ItemAsync(mine)).Status.Should().Be(ChannelVocabulary.StatusPublished);
    }

    [Fact]
    public async Task AC5_NoScopeOrNoStaffSession_FailsClosed()
    {
        var watch = await PublishedAsync(Product("watch"));

        (await IssueAsync(watch, "update", exerciseId: null)).Outcome.Should().Be(WeatherTimelineOutcome.Unauthorized);
        (await IssueAsync(watch, "update", exerciseId: Guid.Empty)).Outcome.Should().Be(WeatherTimelineOutcome.Unauthorized);
        _staff.Present = false;
        (await IssueAsync(watch, "update")).Outcome.Should().Be(WeatherTimelineOutcome.Unauthorized);
        (await WeatherItemCountAsync()).Should().Be(1, "only the original: nothing was drafted");
    }

    // ---- AC-6 telemetry: the funnel's, with the acting human --------------------------------------------

    [Fact]
    public async Task AC6_TheDraftIsTheFunnels_AttributedToTheActingStaffHuman_AndTheHelperAddsNoEvent()
    {
        var watch = await PublishedAsync(Product("watch"));
        var before = await _funnel.EventsAsync();

        var draft = (await IssueAsync(watch, "update")).Value!;

        var row = await ItemAsync(Guid.Parse(draft.Id));
        row.Origin.Should().Be(ChannelVocabulary.OriginController);
        row.ActingHumanId.Should().Be(StaffUserId.ToString(), "the acting human comes from the staff session (COR-018)");
        (await _funnel.EventsAsync()).Should().HaveCount(before.Count, "draft creation is the funnel's write and the funnel emits no event for it; the helper adds none of its own");
    }

    // ---- helpers ----------------------------------------------------------------------------------------

    private static JsonObject Product(string productType, bool ibw = false)
    {
        var payload = new JsonObject
        {
            ["productType"] = productType,
            ["hazard"] = "tornado",
            ["action"] = "new",
            ["zoneSlugs"] = new JsonArray("kestrel-county-north", "kestrel-county-south"),
            ["effectiveScenarioTime"] = "2026-12-02T13:30:00Z",
            ["expiresScenarioTime"] = "2026-12-02T19:00:00Z",
            ["actions"] = new JsonArray("Review your shelter plan."),
            ["delivery"] = new JsonObject { ["raiseAlert"] = true, ["post"] = new JsonObject { ["enabled"] = false } },
        };
        if (ibw || productType == "warning")
        {
            payload["ibw"] = Ibw();
        }

        return payload;
    }

    private static JsonObject Ibw() => new()
    {
        ["what"] = "Radar-indicated rotation.",
        ["where"] = "Northern Kestrel County.",
        ["when"] = "Until 7 PM.",
        ["impacts"] = "Flying debris.",
    };

    private static DateTimeOffset Instant(JsonNode? node) =>
        DateTimeOffset.Parse(node!.GetValue<string>(), System.Globalization.CultureInfo.InvariantCulture);

    private Guid AddWeatherOutlet(Guid exerciseId, string slug)
    {
        using var scope = _funnel.In(exerciseId);
        var outlet = ChannelRows.Outlet(exerciseId, slug, ChannelVocabulary.Weather);
        scope.Db.Outlets.Add(outlet);
        scope.Db.SaveChanges();
        return outlet.Id;
    }

    private Guid SeedWeather(Guid exerciseId)
    {
        using var scope = _funnel.In(exerciseId);
        var outlet = ChannelRows.Outlet(exerciseId, "weather-desk", ChannelVocabulary.Weather);
        scope.Db.Outlets.Add(outlet);
        foreach (var slug in new[] { "kestrel-county-north", "kestrel-county-south" })
        {
            var zone = ChannelRows.Zone(exerciseId, slug);
            scope.Db.WeatherZones.Add(zone);
        }

        scope.Db.SaveChanges();
        return outlet.Id;
    }

    private async Task<Guid> CreateAsync(JsonObject payload, string headline, Guid? exerciseId = null, Guid? outletId = null)
    {
        _funnel.Time.Advance(TimeSpan.FromMinutes(1)); // distinct scenario instants, so the newest-first order is meaningful
        using var scope = _funnel.In(exerciseId ?? _funnel.ExerciseId);
        var result = await scope.Funnel.CreateDraftAsync(
            new ContentWriteRequest
            {
                Kind = ChannelVocabulary.KindWeatherProduct,
                OutletId = (outletId ?? _weatherOutletId).ToString(),
                Headline = headline,
                BodyHtml = "Funnel clouds possible.",
                Payload = payload,
            },
            FunnelHarness.Controller);
        result.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", result.Errors));
        return Guid.Parse(result.Item!.Id);
    }

    private async Task PublishAsync(Guid id, Guid? exerciseId = null)
    {
        _funnel.Time.Advance(TimeSpan.FromMinutes(1));
        using var scope = _funnel.In(exerciseId ?? _funnel.ExerciseId);
        var published = await scope.Funnel.PublishAsync(id, null, FunnelHarness.Controller);
        published.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", published.Errors));
    }

    private async Task<Guid> PublishedAsync(
        JsonObject payload, Guid? exerciseId = null, Guid? outletId = null, string headline = "Tornado Watch for Kestrel County")
    {
        var id = await CreateAsync(payload, headline, exerciseId, outletId);
        await PublishAsync(id, exerciseId);
        return id;
    }

    private async Task<WeatherTimelineResult<ChannelContentStaffDto>> IssueAsync(Guid id, string? action, Guid? exerciseId)
    {
        using var scope = _funnel.In(exerciseId);
        var helper = scope.Services.GetRequiredService<WeatherIssueUpdateService>();
        return await helper.IssueUpdateAsync(id, new WeatherIssueUpdateRequest { Action = action });
    }

    private Task<WeatherTimelineResult<ChannelContentStaffDto>> IssueAsync(Guid id, string? action) =>
        IssueAsync(id, action, _funnel.ExerciseId);

    private async Task<ContentItem> ItemAsync(Guid id)
    {
        using var scope = _funnel.InA();
        return await scope.Db.ContentItems.AsNoTracking().SingleAsync(item => item.Id == id);
    }

    private async Task<int> WeatherItemCountAsync()
    {
        using var scope = _funnel.InA();
        return await scope.Db.ContentItems.CountAsync(item => item.ChannelId == ChannelVocabulary.Weather);
    }

    private sealed class StaffHolder
    {
        public bool Present { get; set; } = true;
    }
}

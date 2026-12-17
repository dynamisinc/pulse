namespace Pulse.WebApi.Tests.Features.Weather.Kinds;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Tests.Features.Weather.Delivery;
using Xunit;

/// <summary>
/// Weather story 13 cold review H-2 (amends story 01): a weather product or forecast is published or scheduled only while every
/// zone it names is live (<see cref="WeatherZonePublishGate"/>), so a draft cannot outlive its deleted zone into force. Unit
/// cases over a fake catalog, then the REAL funnel + <c>AddWeather()</c> (<see cref="WeatherDeliveryHarness"/>, in-memory, no
/// Docker): a draft whose zone was deleted is held on publish and schedule, an already-published product's revise keeps its
/// grandfathered slug, and another exercise's zones never decide. The same check holds a RESTORE (F04's opt-in restore seam),
/// and a revise of an EXPIRED product gets no grandfathering, so neither brings a product back into force with no live zone.
/// </summary>
public sealed class WeatherZonePublishGateTests
{
    private const string South = "kestrel-county-south";

    private const string North = "kestrel-county-north";

    // ---- unit ------------------------------------------------------------------------------------

    [Theory]
    [InlineData(PublishContext.Publish, "publishing")]
    [InlineData(PublishContext.Schedule, "scheduling")]
    public async Task AProductNamingADeletedZone_IsHeld_NamingTheZone(string action, string verb)
    {
        var catalog = new NamedCatalog(["kestrel-county-north"], new() { [South] = "Kestrel County (South)" });
        var gate = new WeatherZonePublishGate(catalog);

        var decision = await gate.EvaluateAsync(Item(WeatherPayloads.Watch()), Context(action));

        decision.Allowed.Should().BeFalse();
        decision.Reason.Should().Be(
            $"This weather product names a zone that no longer exists: Kestrel County (South) ({South}). Choose a live zone before {verb} it.");
    }

    [Fact]
    public async Task AForecastNamingADeletedZone_IsHeld_AndASlugThatNeverExisted_IsNamedBySlug()
    {
        var gate = new WeatherZonePublishGate(new NamedCatalog([], []));

        var decision = await gate.EvaluateAsync(Item(WeatherPayloads.Forecast(), ChannelVocabulary.KindForecast), Context(PublishContext.Publish));

        decision.Allowed.Should().BeFalse();
        decision.Reason.Should().Be(
            "This forecast names a zone that no longer exists: kestrel-county-north. Choose a live zone before publishing it.");
    }

    [Fact]
    public void TwoMissingZones_AreListedInPayloadOrder()
    {
        WeatherZonePublishGate.Message(
                ChannelVocabulary.KindWeatherProduct, PublishContext.Publish, ["b-zone", "a-zone"], new Dictionary<string, string> { ["a-zone"] = "Alpha" })
            .Should().Be("This weather product names zones that no longer exist: b-zone, Alpha (a-zone). Choose live zones before publishing it.");
    }

    [Theory]
    [InlineData(PublishContext.Publish)]
    [InlineData(PublishContext.Schedule)]
    public async Task LiveZones_AnotherKind_OrAnUnreadablePayload_AreAllowed(string action)
    {
        var gate = new WeatherZonePublishGate(new NamedCatalog(WeatherPayloads.Zones, []));
        var noneLive = new WeatherZonePublishGate(new NamedCatalog([], []));
        var news = Item(WeatherPayloads.Watch());
        news.ChannelId = ChannelVocabulary.News;
        var unreadable = Item(null);

        (await gate.EvaluateAsync(Item(WeatherPayloads.Watch()), Context(action))).Allowed.Should().BeTrue();
        (await gate.EvaluateAsync(Item(WeatherPayloads.Forecast(), ChannelVocabulary.KindForecast), Context(action))).Allowed.Should().BeTrue();
        (await noneLive.EvaluateAsync(news, Context(action))).Allowed.Should().BeTrue("another channel is never this gate's");
        (await noneLive.EvaluateAsync(unreadable, Context(action))).Allowed.Should().BeTrue(
            "names no zone; the IBW gate fails closed on an unreadable product");
    }

    // ---- the real funnel -------------------------------------------------------------------------

    [Fact]
    public async Task ADraftWhoseZoneWasDeleted_CannotBePublishedOrScheduled_AndStaysADraft()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.DraftAsync(WeatherPayloads.Watch(), "Tornado Watch");
        await DeleteZoneAsync(harness, harness.ExerciseId, South); // as if deleted before the guard, or around it

        var publish = await harness.PublishAsync(id);
        ContentPublishResult schedule;
        using (var scope = harness.InA())
        {
            schedule = await scope.Funnel.ScheduleAsync(id, "2026-12-02T14:30:00Z", null, WeatherDeliveryHarness.Controller);
        }

        publish.Outcome.Should().Be(ContentPublishOutcome.Held);
        publish.Errors.Should().ContainSingle().Which.Should().Be(
            $"This weather product names a zone that no longer exists: Zone {South} ({South}). Choose a live zone before publishing it.");
        schedule.Outcome.Should().Be(ContentPublishOutcome.Held);
        schedule.Errors.Should().ContainSingle().Which.Should().EndWith("before scheduling it.");
        var item = await harness.ItemAsync(id);
        item.Status.Should().Be(ChannelVocabulary.StatusDraft);
        item.PublishedScenarioTime.Should().BeNull();
        (await harness.AlertsAsync()).Should().BeEmpty("nothing went out");
    }

    [Fact]
    public async Task APublishedProduct_KeepsItsGrandfatheredSlug_OnRevise()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.IssueAsync(WeatherPayloads.Watch(), "Tornado Watch");
        await DeleteZoneAsync(harness, harness.ExerciseId, South);

        var revised = await WeatherDeliveryFunnelTests.TryReviseAsync(harness, id, "correction", "Tornado Watch (corrected)");

        revised.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", revised.Errors ?? []));
        (await harness.ItemAsync(id)).Headline.Should().Be("Tornado Watch (corrected)");
    }

    [Fact]
    public async Task AnotherExercisesDeletedZone_WithTheSameSlug_DoesNotHoldThePublish()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.DraftAsync(WeatherPayloads.Watch(), "Tornado Watch");
        await DeleteZoneAsync(harness, harness.OtherExerciseId, South);

        var publish = await harness.PublishAsync(id);

        publish.Outcome.Should().Be(ContentPublishOutcome.Ok, "only the resolved exercise's zones decide (XC-001)");
    }

    [Fact]
    public async Task TheRestoreGate_UsesTheSameCheck_WithRestoringInTheReason()
    {
        var gate = new WeatherZonePublishGate(new NamedCatalog(["kestrel-county-north"], []));

        var decision = await gate.EvaluateRestoreAsync(Item(WeatherPayloads.Watch()), Context(PublishContext.Restore));

        decision.Allowed.Should().BeFalse();
        decision.Reason.Should().Be(
            $"This weather product names a zone that no longer exists: {South}. Choose a live zone before restoring it.");
    }

    // ---- restore -----------------------------------------------------------------------------------

    [Fact]
    public async Task ARestore_OfARetractedProductWhoseZoneWasDeleted_IsHeld_AndItStaysRetracted()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.IssueAsync(WeatherPayloads.Watch(), "Tornado Watch");
        await RetractAsync(harness, id);
        await DeleteZoneAsync(harness, harness.ExerciseId, South);
        var alertsBefore = await harness.ActiveAlertsForAsync(id);

        var restore = await RestoreAsync(harness, id);

        restore.Outcome.Should().Be(ContentPublishOutcome.Held);
        restore.Errors.Should().ContainSingle().Which.Should().Be(
            $"This weather product names a zone that no longer exists: Zone {South} ({South}). Choose a live zone before restoring it.");
        (await harness.ItemAsync(id)).Status.Should().Be(ChannelVocabulary.StatusRetracted);
        (await harness.ActiveAlertsForAsync(id)).Should().HaveCount(alertsBefore.Count, "no alert came back");
    }

    [Fact]
    public async Task ARestore_WithLiveZones_Succeeds_AndAnotherExercisesDeletedZoneDoesNotHoldIt()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.IssueAsync(WeatherPayloads.Watch(), "Tornado Watch");
        await RetractAsync(harness, id);
        await DeleteZoneAsync(harness, harness.OtherExerciseId, South);

        var restore = await RestoreAsync(harness, id);

        restore.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", restore.Errors));
        (await harness.ItemAsync(id)).Status.Should().Be(ChannelVocabulary.StatusPublished);
    }

    // ---- revise --------------------------------------------------------------------------------------

    [Fact]
    public async Task ARevise_ThatExtendsAnExpiredProduct_WhoseZoneWasDeleted_IsRefused_NamingTheZone()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.IssueAsync(WeatherPayloads.Warning(), "Tornado Warning"); // expires 15:15
        harness.Jump(TimeSpan.FromHours(2)); // now about 16:01: expired
        await DeleteZoneAsync(harness, harness.ExerciseId, North);

        var revised = await WeatherDeliveryFunnelTests.TryReviseAsync(
            harness, id, "update", "Tornado Warning (extended)", payload => payload["expiresScenarioTime"] = "2026-12-02T18:00:00Z");

        revised.Outcome.Should().Be(ContentPublishOutcome.Invalid);
        revised.Errors.Should().ContainSingle().Which.Should().Be(
            $"payload.zoneSlugs[0]: unknown_zone '{North}' is not a zone in this exercise");
        var item = await harness.ItemAsync(id);
        item.PayloadJson.Should().Contain("2026-12-02T15:15:00", "the expired product was not extended");
    }

    [Fact]
    public async Task ARevise_OfAnExpiredProduct_ThatLeavesItExpired_KeepsTheDeletedZoneSlug()
    {
        // Fresh review M-2: a typo fix on an expired product brings nothing into force, so its stored slugs stand.
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.IssueAsync(WeatherPayloads.Warning(), "Tornado Warning"); // expires 15:15
        harness.Jump(TimeSpan.FromHours(2)); // about 16:01
        await DeleteZoneAsync(harness, harness.ExerciseId, North);

        var revised = await WeatherDeliveryFunnelTests.TryReviseAsync(harness, id, "correction", "Tornado Warning (typo fixed)");
        var atNow = await WeatherDeliveryFunnelTests.TryReviseAsync(
            harness, id, "correction", "Tornado Warning (typo fixed again)",
            payload => payload["expiresScenarioTime"] = harness.Clock.CurrentScenarioTime(harness.ExerciseId)!.Value.ToString("O", System.Globalization.CultureInfo.InvariantCulture));

        revised.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", revised.Errors));
        atNow.Outcome.Should().Be(ContentPublishOutcome.Ok, "an expiry AT now is not in force: " + string.Join("; ", atNow.Errors));
        (await harness.ItemAsync(id)).Headline.Should().Be("Tornado Warning (typo fixed again)");
    }

    [Fact]
    public async Task ARevise_OfAnExpiredProduct_IsAllowed_WhileItsZoneIsLive_EvenIfAnotherExerciseDeletedTheSlug()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.IssueAsync(WeatherPayloads.Warning(), "Tornado Warning");
        harness.Jump(TimeSpan.FromHours(2));
        await DeleteZoneAsync(harness, harness.OtherExerciseId, North);

        var revised = await WeatherDeliveryFunnelTests.TryReviseAsync(
            harness, id, "update", "Tornado Warning (extended)", payload => payload["expiresScenarioTime"] = "2026-12-02T18:00:00Z");

        revised.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", revised.Errors));
    }

    [Fact]
    public async Task ARevise_OfAWarningStillInForce_KeepsItsGrandfatheredSlug()
    {
        using var harness = WeatherDeliveryHarness.Create();
        var id = await harness.IssueAsync(WeatherPayloads.Warning(), "Tornado Warning"); // in force until 15:15
        await DeleteZoneAsync(harness, harness.ExerciseId, North);

        var revised = await WeatherDeliveryFunnelTests.TryReviseAsync(harness, id, "correction", "Tornado Warning (corrected)");

        revised.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", revised.Errors));
    }

    [Fact]
    public async Task ARevise_OfAPublishedProductWhoseStoredExpiryDoesNotRead_GetsNoGrandfathering()
    {
        using var harness = new WeatherKindHarness();
        var exercise = harness.NewExercise();
        var stored = WeatherPayloads.Watch();
        stored["expiresScenarioTime"] = "not an instant";
        var published = await harness.SeedAsync(exercise, ChannelVocabulary.KindWeatherProduct, ChannelVocabulary.StatusPublished, stored);
        harness.Catalog(exercise).Live.Remove(South);

        var result = await new WeatherProductDescriptor().ValidatePayloadAsync(
            WeatherPayloads.Watch(), harness.ValidationContext(exercise, published.Id, targetStatus: ChannelVocabulary.StatusPublished));

        result.Errors.Should().ContainSingle().Which.Should().StartWith($"payload.zoneSlugs[1]: unknown_zone '{South}'",
            "an item whose expiry cannot be read is not known to be standing, so it keeps nothing");
    }

    private static async Task RetractAsync(WeatherDeliveryHarness harness, Guid id)
    {
        using var scope = harness.InA();
        (await scope.Funnel.RetractAsync(id, WeatherDeliveryHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
    }

    private static async Task<ContentPublishResult> RestoreAsync(WeatherDeliveryHarness harness, Guid id)
    {
        using var scope = harness.InA();
        return await scope.Funnel.RestoreAsync(id, WeatherDeliveryHarness.Controller);
    }

    private static async Task DeleteZoneAsync(WeatherDeliveryHarness harness, Guid exerciseId, string slug)
    {
        using var scope = harness.In(exerciseId);
        var zone = await scope.Db.WeatherZones.SingleAsync(z => z.Slug == slug);
        scope.Db.WeatherZones.Remove(zone); // converted to a soft delete by PulseDbContext (XC-010)
        await scope.Db.SaveChangesAsync();
    }

    private static PublishContext Context(string action) =>
        new() { Action = action, Origin = ChannelVocabulary.OriginController, ActingHumanId = "staff-1" };

    private static ContentItem Item(JsonObject? payload, string kind = ChannelVocabulary.KindWeatherProduct) => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = Guid.NewGuid(),
        ChannelId = ChannelVocabulary.Weather,
        Kind = kind,
        OutletId = Guid.NewGuid(),
        Slug = "tornado-watch",
        Status = ChannelVocabulary.StatusDraft,
        Headline = "Tornado Watch",
        BodyHtml = string.Empty,
        PayloadJson = payload?.ToJsonString() ?? "not json",
        CreatedScenarioTime = DateTimeOffset.UnixEpoch,
        CreatedWallClock = DateTimeOffset.UnixEpoch,
        Origin = ChannelVocabulary.OriginController,
        ActingHumanId = "staff-1",
    };

    /// <summary>A catalog over a live set, resolving soft-deleted names from <paramref name="deletedNames"/>.</summary>
    private sealed class NamedCatalog(IEnumerable<string> live, Dictionary<string, string> deletedNames) : IWeatherZoneCatalog
    {
        private readonly HashSet<string> _live = new(live, StringComparer.Ordinal);

        public Task<bool> HasAnyAsync(CancellationToken cancellationToken = default) => Task.FromResult(_live.Count > 0);

        public Task<IReadOnlySet<string>> ExistAsync(IReadOnlyCollection<string> slugs, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlySet<string>>(slugs.Where(s => !_live.Contains(s)).ToHashSet(StringComparer.Ordinal));

        public Task<IReadOnlyList<WeatherZoneRef>> ResolveAsync(
            IReadOnlyCollection<string> slugs, bool includeDeleted, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<WeatherZoneRef>>(
                [.. slugs.Where(deletedNames.ContainsKey).Select(s => new WeatherZoneRef(s, deletedNames[s]))]);
    }
}

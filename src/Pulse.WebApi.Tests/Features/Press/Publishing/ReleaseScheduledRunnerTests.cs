namespace Pulse.WebApi.Tests.Features.Press.Publishing;

using System;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Content.Scheduling;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 05 AC-3's runner clause, end to end now that F05 (#817) is merged: a participant release scheduled
/// through story 05's schedule verb is published by ONE real <see cref="ContentScheduleRunner"/> tick, at its embargo time,
/// as the human who scheduled it, with the persisted cross-post replayed and exactly one <c>press_release</c>
/// (<c>embargoed: true</c>, never a <c>content_published</c>, FC-6). A refused runner publish returns the release to an
/// editable draft whose staff-only <c>lastError</c> never reaches the author view (XC-002). EF in-memory, no Docker.
/// </summary>
public sealed class ReleaseScheduledRunnerTests
{
    [Fact]
    public async Task OneRunnerTick_PublishesTheEmbargoedRelease_AtItsTime_AsTheAuthor_WithOnePressRelease_AndTheCrossPost()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var embargo = FunnelHarness.ScenarioStart.AddMinutes(30);
        await ScheduleAsync(world, draft, embargo, crossPost: true);

        world.Press.Funnel.Clock.Jump(world.ExerciseId, 45);
        (await Runner(world).RunTickAsync()).Should().Be(1);

        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        item.Status.Should().Be(ChannelVocabulary.StatusPublished);
        item.PublishedScenarioTime.Should().Be(embargo, "the runner stamps a due item at its own scheduled time (COR-051)");

        var events = (await world.Press.Funnel.EventsAsync()).Where(e => e.Target?.EntityId == draft.Id).ToList();
        events.Should().NotContain(e => e.EventType == ChannelTelemetryEventTypes.ContentPublished, "never also content_published");
        var release = events.Should().ContainSingle(e => e.EventType == ContentTelemetry.PressRelease).Subject;
        release.Origin.Should().Be(ChannelVocabulary.OriginParticipant);
        release.Actor.ActingHumanId.Should().Be(Author, "the runner publishes as the human who scheduled it");
        var payload = JsonNode.Parse(release.Payload!)!.AsObject();
        payload.Select(p => p.Key).Should().BeEquivalentTo(PressTelemetry.Release.PayloadKeys, "exactly the PC-5 keys");
        payload["embargoed"]!.GetValue<bool>().Should().BeTrue("the embargo released it");
        payload["embargoBrokenEarly"]!.GetValue<bool>().Should().BeFalse();
        payload["crossPost"]!.GetValue<bool>().Should().BeTrue();

        world.Press.Funnel.PairedPoster!.Posts.Should().ContainSingle("the cross-post decided at schedule time fires once")
            .Which.Should().Be((Guid.Parse(draft.Id), (string?)null, new ContentCaller
            {
                Origin = ChannelVocabulary.OriginParticipant,
                ActingHumanId = Author,
            }));
        (await Runner(world).RunTickAsync()).Should().Be(0, "a second tick finds nothing left to publish");
        world.Press.Funnel.PairedPoster.Posts.Should().ContainSingle();
    }

    [Fact]
    public async Task ARefusedRunnerPublish_ReturnsTheReleaseToAnEditableDraft_AndTheAuthorNeverSeesTheLastError()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        await ScheduleAsync(world, draft, FunnelHarness.ScenarioStart.AddMinutes(10), crossPost: false);

        // A funnel publish gate holds it at publish time (the path story 06's approval gate will take); the runner records
        // the refusal and returns the release to draft.
        world.Press.Funnel.Gates.Add(new TestGate(ContentPublishGateDecision.Hold("Awaiting approval.")));
        world.Press.Funnel.Clock.Jump(world.ExerciseId, 20);
        await Runner(world).RunTickAsync();
        world.Press.Funnel.Gates.Clear();

        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        item.Status.Should().Be(ChannelVocabulary.StatusDraft);
        item.LastError.Should().Contain("Awaiting approval.", "staff see why it did not go out");
        var events = await world.Press.Funnel.EventsAsync();
        events.Should().NotContain(e => e.Target!.EntityId == draft.Id && e.EventType == ContentTelemetry.PressRelease);
        events.Where(e => e.Target?.EntityId == draft.Id && e.EventType == ChannelTelemetryEventTypes.ContentScheduleFailed)
            .Should().ContainSingle("the refusal is recorded once (story 12 reads it as the funnel's event)")
            .Which.Actor.ActingHumanId.Should().Be(Author, "the runner acted as the human who scheduled it");

        ReleaseAuthorDto view;
        using (var scope = world.Press.InA())
        {
            var read = await Service(scope).GetAsync(Author, Guid.Parse(draft.Id));
            read.Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
            view = read.Value!;
        }

        view.State.Should().Be(PressVocabulary.StateDraft, "it reads as a draft again");
        JsonSerializer.Serialize(view).Should().NotContainEquivalentOf("lastError", "lastError is staff-only (XC-002)")
            .And.NotContain("Awaiting approval.");

        var edited = await world.UpdateAsync(Author, draft.Id, Write(world.Org, headline: "Edited after the refusal", version: view.Version));
        edited.Outcome.Should().Be(ReleaseAuthorOutcome.Ok, "the author can edit it again");
        edited.Value!.Headline.Should().Be("Edited after the refusal");
    }

    [Fact]
    public async Task AReleasePublishedEarly_IsNeverPublishedAgainByTheRunner()
    {
        // Cold review W-3's follow-up: publish-now leaves ScheduledScenarioTime and PublishOptionsJson on the published row,
        // but the runner only picks up scheduled rows, so the embargo passing changes nothing.
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        await ScheduleAsync(world, draft, FunnelHarness.ScenarioStart.AddMinutes(30), crossPost: true);
        using (var scope = world.Press.InA())
        {
            var version = (await world.Press.Funnel.ItemAsync(draft.Id)).Version;
            (await scope.Services.GetRequiredService<ReleasePublishService>().PublishAsync(
                Author, Guid.Parse(draft.Id), new ReleasePublishRequest { Confirmed = true, Version = version }))
                .Outcome.Should().Be(ReleasePublishOutcome.Ok);
        }

        var publishedAt = (await world.Press.Funnel.ItemAsync(draft.Id)).PublishedScenarioTime;
        world.Press.Funnel.Clock.Jump(world.ExerciseId, 45);
        (await Runner(world).RunTickAsync()).Should().Be(0, "the release is published, not scheduled");

        (await world.Press.Funnel.ItemAsync(draft.Id)).PublishedScenarioTime.Should().Be(publishedAt);
        (await world.Press.Funnel.EventsAsync()).Count(e => e.Target?.EntityId == draft.Id && e.EventType == ContentTelemetry.PressRelease)
            .Should().Be(1, "one release, one press_release");
        world.Press.Funnel.PairedPoster!.Posts.Should().BeEmpty("the publish-now sent no crossPost, and the stored one is never replayed");
    }

    private static async Task ScheduleAsync(ReleaseAuthorWorld world, ReleaseAuthorDto draft, DateTimeOffset at, bool crossPost)
    {
        using var scope = world.Press.InA();
        var scheduled = await scope.Services.GetRequiredService<ReleasePublishService>().ScheduleAsync(
            Author,
            Guid.Parse(draft.Id),
            new ReleaseScheduleRequest
            {
                Confirmed = true,
                Version = draft.Version,
                ScenarioTime = at.ToString("o", System.Globalization.CultureInfo.InvariantCulture),
                CrossPost = crossPost ? new ReleaseCrossPostRequest() : null,
            });
        scheduled.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", scheduled.Errors));
    }

    private static ContentScheduleRunner Runner(ReleaseAuthorWorld world) => new(
        world.Press.Funnel.ScopeFactory,
        new PauseTierRegistry(world.Press.Funnel.Clock, new NullPauseOverlayPublisher(), NullLogger<PauseTierRegistry>.Instance),
        world.Press.Funnel.Clock,
        world.Press.Funnel.Time,
        new ContentScheduleSignal(),
        new ContentScheduleRunnerOptions(),
        NullLogger<ContentScheduleRunner>.Instance);
}

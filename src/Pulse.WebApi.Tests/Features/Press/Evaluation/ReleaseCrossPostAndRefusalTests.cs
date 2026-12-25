namespace Pulse.WebApi.Tests.Features.Press.Evaluation;

using System;
using System.Globalization;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Content.Scheduling;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Evaluation;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 12 (#748), Tom's 12/22 additions, end to end over the real funnel, the real <c>AddPress()</c> and ONE real
/// <see cref="ContentScheduleRunner"/> tick (EF in-memory, no Docker):
/// <list type="number">
/// <item>The paired post's outcome is recorded once per cross-post publish (<c>press_crosspost_outcome</c>), and an embargoed
/// release whose post fails reads in the evaluation model exactly like publish-now's <c>pairedPost: failed</c>.</item>
/// <item>A refused runner publish (the funnel's <c>content_schedule_failed</c>; the release back to draft, no <c>press_*</c>
/// event) reads as an embargo outcome, <c>refused</c>, with the staff-only reason.</item>
/// </list>
/// Neither reaches a participant or author DTO (XC-002).
/// </summary>
public sealed class ReleaseCrossPostAndRefusalTests
{
    [Fact]
    public async Task PublishNow_AFailedPairedPost_IsRecordedAsFailed_WithTheResponsesOwnReason()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.PairedPoster = new FakePairedPoster { OnPost = () => throw new InvalidOperationException("social down") };
        var draft = await world.CreateAsync();

        var result = await WithPublisher(world, p => p.PublishAsync(
            Author, Guid.Parse(draft.Id), new ReleasePublishRequest { Confirmed = true, Version = draft.Version, CrossPost = new() }));

        result.Outcome.Should().Be(ReleasePublishOutcome.Ok);
        result.Value!.PairedPost!.Status.Should().Be(ReleasePairedPostStatuses.Failed);
        var recorded = await OutcomeAsync(world, draft.Id);
        recorded["outcome"]!.GetValue<string>().Should().Be(ReleaseCrossPostOutcomes.Failed);
        recorded["reason"]!.GetValue<string>().Should().Be(result.Value.PairedPost.Message, "the funnel's own words, as the response gave them");

        var crossPost = (await ReleaseAsync(world)).CrossPost;
        crossPost.Requested.Should().BeTrue();
        crossPost.Posted.Should().BeFalse();
        crossPost.Outcome.Should().Be(ReleaseCrossPostOutcomes.Failed);
        crossPost.Reason.Should().Be(ContentPublishService.PairedPostFailedMessage);
    }

    [Fact]
    public async Task OnEmbargo_AFailedPairedPost_IsRecordedTheSameWayAsPublishNow_ByOneRealRunnerTick()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        world.Press.Funnel.PairedPoster = new FakePairedPoster { OnPost = () => throw new InvalidOperationException("social down") };
        var draft = await world.CreateAsync();
        var embargo = FunnelHarness.ScenarioStart.AddMinutes(30);
        await ScheduleAsync(world, draft, embargo, crossPost: true);

        world.Press.Funnel.Clock.Jump(world.ExerciseId, 45);
        (await Runner(world).RunTickAsync()).Should().Be(1);

        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusPublished, "a failed post never blocks the publish");
        world.Press.Funnel.PairedPoster.Posts.Should().ContainSingle("the runner replayed the cross-post decided at schedule time");

        var events = (await world.Press.Funnel.EventsAsync()).Where(e => e.Target?.EntityId == draft.Id).ToList();
        var row = events.Should().ContainSingle(e => e.EventType == PressTelemetry.CrossPostOutcomeEventType).Subject;
        row.Channel.Should().Be(ChannelVocabulary.Press);
        row.Actor.ActingHumanId.Should().Be(Author, "the runner published as the human who scheduled it");
        row.Actor.PersonaId.Should().Be(world.Org.ToString(), "the org handle, as on every PC-5 server event");
        row.ScenarioTime.Should().Be(embargo, "the cross-post happened at the release's publish instant (scenario time)");
        var payload = JsonNode.Parse(row.Payload!)!.AsObject();
        payload["outcome"]!.GetValue<string>().Should().Be(ReleaseCrossPostOutcomes.Failed);
        payload["reason"]!.GetValue<string>().Should().Be(
            ContentPublishService.PairedPostFailedMessage, "word for word what publish-now's pairedPost.message says");
        payload.Select(p => p.Key).Should().BeSubsetOf(PressTelemetry.CrossPostOutcome.PayloadKeys);

        var crossPost = (await ReleaseAsync(world)).CrossPost;
        crossPost.Should().BeEquivalentTo(
            new { Requested = (bool?)true, Posted = false, Outcome = ReleaseCrossPostOutcomes.Failed, Reason = ContentPublishService.PairedPostFailedMessage },
            "the evaluator sees the same signal whether the release published now or on embargo");

        await AssertNoParticipantOrAuthorLeakAsync(world, draft.Id);
    }

    [Fact]
    public async Task OnEmbargo_APostedCrossPost_IsRecordedAsPosted_WithThePairedPostId()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        await ScheduleAsync(world, draft, FunnelHarness.ScenarioStart.AddMinutes(10), crossPost: true);

        world.Press.Funnel.Clock.Jump(world.ExerciseId, 20);
        (await Runner(world).RunTickAsync()).Should().Be(1);

        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        var recorded = await OutcomeAsync(world, draft.Id);
        recorded["outcome"]!.GetValue<string>().Should().Be(ReleaseCrossPostOutcomes.Posted);
        recorded["pairedPostId"]!.GetValue<string>().Should().Be(item.PairedPostId!.Value.ToString());
        recorded["reason"].Should().BeNull();
        (await ReleaseAsync(world)).CrossPost.Outcome.Should().Be(ReleaseCrossPostOutcomes.Posted);
    }

    [Fact]
    public async Task NoPairedPoster_IsRecordedAsSkipped_WithTheResponsesOwnReason()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync(configure: services => services.RemoveAll<IPairedSocialPoster>());
        var draft = await world.CreateAsync();

        var result = await WithPublisher(world, p => p.PublishAsync(
            Author, Guid.Parse(draft.Id), new ReleasePublishRequest { Confirmed = true, Version = draft.Version, CrossPost = new() }));

        result.Value!.PairedPost!.Status.Should().Be(ReleasePairedPostStatuses.Skipped);
        var recorded = await OutcomeAsync(world, draft.Id);
        recorded["outcome"]!.GetValue<string>().Should().Be(ReleaseCrossPostOutcomes.Skipped);
        recorded["reason"]!.GetValue<string>().Should().Be(result.Value.PairedPost.Message);
    }

    [Fact]
    public async Task APublishWithNoCrossPost_RecordsNoOutcome()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();

        (await WithPublisher(world, p => p.PublishAsync(
            Author, Guid.Parse(draft.Id), new ReleasePublishRequest { Confirmed = true, Version = draft.Version })))
            .Outcome.Should().Be(ReleasePublishOutcome.Ok);

        (await world.Press.Funnel.EventsAsync()).Should().NotContain(e => e.EventType == PressTelemetry.CrossPostOutcomeEventType);
        var crossPost = (await ReleaseAsync(world)).CrossPost;
        crossPost.Requested.Should().BeFalse();
        crossPost.Outcome.Should().BeNull("nothing was asked for, so nothing is recorded");
    }

    [Fact]
    public void Classify_PostedWins_ARequestWithNoPostIsFailedPendingTheSkipChecks_AndNothingElseIsRecorded()
    {
        PressReleaseObserver.Classify(Guid.NewGuid(), requested: null).Should().Be((ReleaseCrossPostOutcomes.Posted, (string?)null));
        PressReleaseObserver.Classify(null, requested: true).Should().Be(
            (ReleaseCrossPostOutcomes.Failed, ContentPublishService.PairedPostFailedMessage));
        PressReleaseObserver.Classify(null, requested: false).Should().BeNull();
        PressReleaseObserver.Classify(null, requested: null).Should().BeNull("a staff publish does not say whether one was asked for");
    }

    [Fact]
    public async Task ARefusedRunnerPublish_ReadsAsARefusedEmbargo_WithTheStaffOnlyReason_AndNoPressEvent()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var embargo = FunnelHarness.ScenarioStart.AddMinutes(10);
        await ScheduleAsync(world, draft, embargo, crossPost: false);

        world.Press.Funnel.Gates.Add(new TestGate(ContentPublishGateDecision.Hold("Awaiting approval.")));
        world.Press.Funnel.Clock.Jump(world.ExerciseId, 20);
        await Runner(world).RunTickAsync();
        world.Press.Funnel.Gates.Clear();

        var events = (await world.Press.Funnel.EventsAsync()).Where(e => e.Target?.EntityId == draft.Id).ToList();
        events.Should().ContainSingle(e => e.EventType == ChannelTelemetryEventTypes.ContentScheduleFailed);
        events.Should().NotContain(e => e.EventType == ContentTelemetry.PressRelease || e.EventType == PressTelemetry.CrossPostOutcomeEventType);

        var release = await ReleaseAsync(world);
        release.Status.Should().Be(ChannelVocabulary.StatusDraft, "the refusal returned it to draft");
        release.Published.Should().BeNull();
        release.Embargo.Select(e => e.Kind).Should().Equal(ReleaseAuditKinds.EmbargoSet, ReleaseAuditKinds.EmbargoRefused);
        var refused = release.Embargo[1];
        refused.Reason.Should().Contain("Awaiting approval.", "the funnel's staff-only lastError text");
        refused.ScheduledScenarioTime.Should().Be(EvaluationInstantDto.Iso(embargo), "the embargo time that came due");
        refused.At.ScenarioTime.Should().NotBeNullOrEmpty();
        refused.At.WallClock.Should().NotBeNullOrEmpty("staff DTOs carry both clocks");
        release.Attribution.SelectMany(a => a.Actions).Should().NotContain(
            ReleaseAttributionActions.Published, "a refused publish is nobody's publish");

        await AssertNoParticipantOrAuthorLeakAsync(world, draft.Id, "Awaiting approval.");
    }

    // ---- helpers ----

    private static async Task AssertNoParticipantOrAuthorLeakAsync(ReleaseAuthorWorld world, string id, string? reason = null)
    {
        using var scope = world.Press.InA();
        var read = await Service(scope).GetAsync(Author, Guid.Parse(id));
        read.Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
        var json = JsonSerializer.Serialize(read.Value);
        json.Should().NotContain(PressTelemetry.CrossPostOutcomeEventType).And.NotContain("\"outcome\"", "staff-only (XC-002)");
        if (reason is not null)
        {
            json.Should().NotContain(reason, "the refusal reason is staff-only (XC-002)");
        }
    }

    private static async Task<JsonObject> OutcomeAsync(ReleaseAuthorWorld world, string id)
    {
        var row = (await world.Press.Funnel.EventsAsync())
            .Should().ContainSingle(e => e.EventType == PressTelemetry.CrossPostOutcomeEventType && e.Target!.EntityId == id, "one per publish")
            .Subject;
        return JsonNode.Parse(row.Payload!)!.AsObject();
    }

    private static async Task<ReleaseEvaluationDto> ReleaseAsync(ReleaseAuthorWorld world)
    {
        using var scope = world.Press.InA();
        var list = await scope.Services.GetRequiredService<ReleaseEvaluationService>().ListAsync();
        list.Outcome.Should().Be(ReleaseEvaluationOutcome.Ok);
        return list.Value!.Releases.Should().ContainSingle().Subject;
    }

    private static async Task<T> WithPublisher<T>(ReleaseAuthorWorld world, Func<ReleasePublishService, Task<T>> call)
    {
        using var scope = world.Press.InA();
        return await call(scope.Services.GetRequiredService<ReleasePublishService>());
    }

    internal static async Task ScheduleAsync(ReleaseAuthorWorld world, ReleaseAuthorDto draft, DateTimeOffset at, bool crossPost)
    {
        var scheduled = await WithPublisher(world, p => p.ScheduleAsync(
            Author,
            Guid.Parse(draft.Id),
            new ReleaseScheduleRequest
            {
                Confirmed = true,
                Version = draft.Version,
                ScenarioTime = at.ToString("o", CultureInfo.InvariantCulture),
                CrossPost = crossPost ? new ReleaseCrossPostRequest() : null,
            }));
        scheduled.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", scheduled.Errors));
    }

    /// <summary>One real F05 runner over the harness's scopes, clock and time (as story 05's runner tests build it).</summary>
    internal static ContentScheduleRunner Runner(ReleaseAuthorWorld world) => new(
        world.Press.Funnel.ScopeFactory,
        new PauseTierRegistry(world.Press.Funnel.Clock, new NullPauseOverlayPublisher(), NullLogger<PauseTierRegistry>.Instance),
        world.Press.Funnel.Clock,
        world.Press.Funnel.Time,
        new ContentScheduleSignal(),
        new ContentScheduleRunnerOptions(),
        NullLogger<ContentScheduleRunner>.Instance);
}

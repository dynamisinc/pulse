namespace Pulse.WebApi.Tests.Features.Press.Evaluation;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Evaluation;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 12 (#748), AC "Reaction hook (PRS-022)": <see cref="PressReleaseObserver"/> over the real funnel and the
/// real <c>AddPress()</c> (EF in-memory). A release publish (now, released by the embargo runner, or a staff publish) raises
/// one <see cref="ReleasePublishedEvent"/> to EVERY hook; a throwing hook never fails the publish nor starves the other hooks;
/// the default hook is a no-op; a restore raises nothing; an out-of-scope call raises nothing (XC-001).
/// </summary>
public sealed class PressReleaseObserverTests
{
    [Fact]
    public async Task APublishNow_RaisesOneEvent_ToEveryHook_WithTheAcShape()
    {
        var hooks = new Hooks();
        using var world = await ReleaseAuthorWorld.CreateAsync(configure: hooks.Register);
        var document = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author);
        var draft = await world.CreateAsync(request: Write(world.Org) with { DocumentMediaId = document.ToString() });

        var result = await PublishAsync(world, OrgMate, draft.Id, new ReleasePublishRequest
        {
            Confirmed = true,
            Version = draft.Version,
            CrossPost = new ReleaseCrossPostRequest { Text = "Shelters are open." },
        });

        result.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", result.Errors));
        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        foreach (var hook in new[] { hooks.First, hooks.Second })
        {
            var raised = hook.Calls.Should().ContainSingle("one event per publish, to every hook").Subject;
            raised.ContentItemId.Should().Be(item.Id);
            raised.OrgPersonaId.Should().Be(world.Org);
            raised.PublishedScenarioTime.Should().Be(item.PublishedScenarioTime!.Value, "scenario time, never the wall clock");
            raised.Headline.Should().Be(item.Headline);
            raised.DocumentPresent.Should().BeTrue("the release carries an attached PDF");
            raised.CrossPosted.Should().BeTrue("the paired post was created");
            raised.ActingHumanId.Should().Be(OrgMate, "the human behind THIS publish, not the drafter (COR-018)");
            raised.OutletId.Should().Be(item.OutletId);
        }
    }

    [Fact]
    public async Task AThrowingHook_NeverFailsThePublish_AndTheOtherHooksStillRun()
    {
        var hooks = new Hooks(firstThrows: true);
        using var world = await ReleaseAuthorWorld.CreateAsync(configure: hooks.Register);
        var draft = await world.CreateAsync();

        var result = await PublishAsync(world, Author, draft.Id, new ReleasePublishRequest { Confirmed = true, Version = draft.Version });

        result.Outcome.Should().Be(ReleasePublishOutcome.Ok, "a failing hook is logged, never rolled into the publish (PRS-022)");
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusPublished);
        hooks.First.Calls.Should().ContainSingle("the throwing hook was called");
        hooks.Second.Calls.Should().ContainSingle("a hook after a failing one still runs");
        var draftNoCrossPost = hooks.Second.Calls.Single();
        draftNoCrossPost.CrossPosted.Should().BeFalse();
        draftNoCrossPost.DocumentPresent.Should().BeFalse();
    }

    [Fact]
    public async Task TheEmbargoRunnersPublish_RaisesTheEvent_AsTheSchedulingHuman()
    {
        var hooks = new Hooks();
        using var world = await ReleaseAuthorWorld.CreateAsync(configure: hooks.Register);
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        using (var scope = world.Press.InA())
        {
            (await scope.Services.GetRequiredService<ReleasePublishService>().ScheduleAsync(
                Author,
                Guid.Parse(draft.Id),
                new ReleaseScheduleRequest
                {
                    Confirmed = true, Version = draft.Version, ScenarioTime = FunnelHarness.ScenarioStart.AddHours(1).ToString("o"),
                })).Outcome.Should().Be(ReleasePublishOutcome.Ok);
        }

        hooks.First.Calls.Should().BeEmpty("an embargo set is not a publish");

        // The F05 runner publishes through the funnel with no options of its own, as the scheduling human.
        using (var scope = world.Press.InA())
        {
            (await scope.Funnel.PublishAsync(
                Guid.Parse(draft.Id), null, new ContentCaller { Origin = ChannelVocabulary.OriginParticipant, ActingHumanId = Author }))
                .Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        hooks.First.Calls.Should().ContainSingle().Which.ActingHumanId.Should().Be(Author);
    }

    [Fact]
    public async Task AStaffPublishOfARelease_RaisesTheEvent_AndARestoreRaisesNothing()
    {
        var hooks = new Hooks();
        using var world = await ReleaseAuthorWorld.CreateAsync(configure: hooks.Register);
        var draft = await world.CreateAsync();
        var id = Guid.Parse(draft.Id);
        using (var scope = world.Press.InA())
        {
            (await scope.Funnel.PublishAsync(id, null, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        hooks.First.Calls.Should().ContainSingle("a controller publishing as the org is a release publish too (PRS-020)")
            .Which.ActingHumanId.Should().Be(FunnelHarness.Controller.ActingHumanId);

        using (var scope = world.Press.InA())
        {
            (await scope.Funnel.RetractAsync(id, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        using (var scope = world.Press.InA())
        {
            (await scope.Funnel.RestoreAsync(id, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        hooks.First.Calls.Should().ContainSingle("a restore is not a new release publish");
    }

    [Fact]
    public async Task TheDefaultHook_IsTheNoOp_AndAPublishSucceedsWithIt()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        using (var scope = world.Press.InA())
        {
            scope.Services.GetServices<IReleaseReactionHook>().Should().ContainSingle().Which.Should().BeOfType<NoOpReleaseReactionHook>();
            scope.Services.GetServices<IContentPublishedObserver>().OfType<PressReleaseObserver>().Should().ContainSingle();
        }

        var draft = await world.CreateAsync();
        (await PublishAsync(world, Author, draft.Id, new ReleasePublishRequest { Confirmed = true, Version = draft.Version }))
            .Outcome.Should().Be(ReleasePublishOutcome.Ok);
    }

    [Fact]
    public async Task OutOfScope_OrNotARelease_RaisesNothing()
    {
        var hooks = new Hooks();
        using var world = await ReleaseAuthorWorld.CreateAsync(configure: hooks.Register);
        var draft = await world.CreateAsync();
        (await PublishAsync(world, Author, draft.Id, new ReleasePublishRequest { Confirmed = true, Version = draft.Version }))
            .Outcome.Should().Be(ReleasePublishOutcome.Ok);
        var item = await world.Press.Funnel.ItemAsync(draft.Id);
        hooks.First.Calls.Clear();

        var outcome = new PublishSideEffectsOutcome { AlertRequested = false };
        foreach (var scopeId in new Guid?[] { null, Guid.Empty, world.Press.OtherExerciseId })
        {
            using var scope = world.Press.In(scopeId);
            await Observer(scope).OnPublishSideEffectsCompletedAsync(item, outcome);
        }

        using (var scope = world.Press.InA())
        {
            var article = Pulse.WebApi.Tests.Data.ChannelRows.ContentItem(world.ExerciseId, world.Press.Funnel.OutletId);
            await Observer(scope).OnPublishSideEffectsCompletedAsync(article, outcome);
            await Observer(scope).OnPublishedAsync(item);
        }

        hooks.First.Calls.Should().BeEmpty("fail closed outside the item's exercise; an article is not a release (XC-001)");
    }

    [Fact]
    public async Task AHungHook_IsAbandonedAtTheTimeout_AndTheNextHookStillRuns()
    {
        var hung = new HungHook();
        var after = new RecordingHook(throws: false);
        using var world = await ReleaseAuthorWorld.CreateAsync(configure: services =>
        {
            services.AddScoped<IReleaseReactionHook>(_ => hung);
            services.AddScoped<IReleaseReactionHook>(_ => after);
        });
        var draft = await world.CreateAsync();
        using (var scope = world.Press.InA())
        {
            // Let the real publish run under a short timeout so the test does not wait the production 5 s.
            Observer(scope).HookTimeout = TimeSpan.FromMilliseconds(200);
            var publish = await scope.Services.GetRequiredService<ReleasePublishService>().PublishAsync(
                Author, Guid.Parse(draft.Id), new ReleasePublishRequest { Confirmed = true, Version = draft.Version });

            publish.Outcome.Should().Be(ReleasePublishOutcome.Ok, "a hung hook never holds up or fails the publish (S-3)");
        }

        hung.Started.Should().BeTrue();
        hung.TokenCancelled.Should().BeTrue("the hook's token is cancelled at the timeout");
        after.Calls.Should().ContainSingle("the observer stopped waiting for the hung hook and moved on");
        PressReleaseObserver.DefaultHookTimeout.Should().Be(TimeSpan.FromSeconds(5));
    }

    private static PressReleaseObserver Observer(FunnelHarness.Scope scope) =>
        scope.Services.GetServices<IContentPublishedObserver>().OfType<PressReleaseObserver>().Single();

    private static async Task<ReleasePublishResult<ReleaseActionResultDto>> PublishAsync(
        ReleaseAuthorWorld world, string human, string id, ReleasePublishRequest request)
    {
        using var scope = world.Press.InA();
        return await scope.Services.GetRequiredService<ReleasePublishService>().PublishAsync(human, Guid.Parse(id), request);
    }

    /// <summary>Two recording hooks, registered after the no-op default.</summary>
    private sealed class Hooks
    {
        public Hooks(bool firstThrows = false)
        {
            First = new RecordingHook(firstThrows);
            Second = new RecordingHook(throws: false);
        }

        public RecordingHook First { get; }

        public RecordingHook Second { get; }

        public void Register(IServiceCollection services)
        {
            services.AddScoped<IReleaseReactionHook>(_ => First);
            services.AddScoped<IReleaseReactionHook>(_ => Second);
        }
    }

    /// <summary>A hook that never completes on its own and ignores cancellation (only observes it).</summary>
    private sealed class HungHook : IReleaseReactionHook
    {
        public bool Started { get; private set; }

        public bool TokenCancelled { get; private set; }

        public Task OnReleasePublishedAsync(ReleasePublishedEvent published, CancellationToken cancellationToken = default)
        {
            Started = true;
            cancellationToken.Register(() => TokenCancelled = true);
            return new TaskCompletionSource().Task;
        }
    }

    private sealed class RecordingHook : IReleaseReactionHook
    {
        private readonly bool _throws;

        public RecordingHook(bool throws) => _throws = throws;

        public List<ReleasePublishedEvent> Calls { get; } = [];

        public Task OnReleasePublishedAsync(ReleasePublishedEvent published, CancellationToken cancellationToken = default)
        {
            Calls.Add(published);
            return _throws ? throw new InvalidOperationException("E8 broke") : Task.CompletedTask;
        }
    }
}

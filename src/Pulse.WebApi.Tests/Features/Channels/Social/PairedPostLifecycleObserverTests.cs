namespace Pulse.WebApi.Tests.Features.Channels.Social;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Social;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Features.Social.Moderation;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Xunit;

/// <summary>
/// channels-foundation story 18, Gate-1 decision 1 (Docker-free): a retract or delete hides the item's paired post through
/// the takedown seam, with one <c>steering_action</c>; only the paired post is touched; a post already down stays as it is;
/// the observer acts only inside the item's exercise. Social's real takedown needs a relational store for its atomic update,
/// so here it is <see cref="InMemoryPairedPostTakedown"/>, which keeps the same rules (scoped lookup, already-down no-op,
/// <c>PostRemoved</c>); <see cref="PairedSocialPosterSqlTests"/> runs the real one.
/// </summary>
public sealed class PairedPostLifecycleObserverTests
{
    [Fact]
    public async Task Retract_HidesThePairedPost_WithOnePostRemoved_AndOneSteeringAction()
    {
        using var harness = Create(out var takedowns);
        var (itemId, postId) = await PublishPairedAsync(harness);

        using (var scope = harness.InA())
        {
            (await scope.Funnel.RetractAsync(itemId, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        (await PostAsync(harness, postId)).DeletedAt.Should().NotBeNull("a retract hides the paired post (soft delete, XC-010)");
        harness.Broadcaster.RemovedPosts.Should().ContainSingle().Which.Should().Be((harness.ExerciseId, postId));
        takedowns.Calls.Should().ContainSingle().Which.Should().Be(postId);

        var hide = (await SteeringActionsAsync(harness)).Should().ContainSingle("one event per hide").Which;
        hide.ExerciseId.Should().Be(harness.ExerciseId);
        hide.Channel.Should().Be("system");
        hide.Target!.EntityType.Should().Be("post");
        hide.Target.EntityId.Should().Be(postId.ToString());
        hide.Actor.Kind.Should().Be("system");
        hide.Actor.ActingHumanId.Should().Be(FunnelHarness.Controller.ActingHumanId, "no staff session: the item's provenance");
        hide.Origin.Should().BeNull("a controller origin has no telemetry origin");
        var payload = JsonDocument.Parse(hide.Payload!).RootElement;
        payload.GetProperty("action").GetString().Should().Be("takedown");
        payload.GetProperty("category").GetString().Should().Be(TakedownCategories.Other);
        payload.GetProperty("reason").GetString().Should().Be(PairedPostLifecycleObserver.ReasonRetracted);
        payload.GetProperty("contentId").GetString().Should().Be(itemId.ToString());
    }

    [Fact]
    public async Task Delete_HidesThePairedPost_WithOneSteeringAction()
    {
        using var harness = Create(out _);
        var (itemId, postId) = await PublishPairedAsync(harness);

        using (var scope = harness.InA())
        {
            (await scope.Funnel.SoftDeleteAsync(itemId, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        (await PostAsync(harness, postId)).DeletedAt.Should().NotBeNull("a delete hides the paired post");
        harness.Broadcaster.RemovedPosts.Should().ContainSingle().Which.PostId.Should().Be(postId);
        var hide = (await SteeringActionsAsync(harness)).Should().ContainSingle().Which;
        JsonDocument.Parse(hide.Payload!).RootElement.GetProperty("reason").GetString()
            .Should().Be(PairedPostLifecycleObserver.ReasonDeleted);
    }

    [Fact]
    public async Task RetractThenDelete_HidesOnce()
    {
        using var harness = Create(out var takedowns);
        var (itemId, _) = await PublishPairedAsync(harness);

        using (var scope = harness.InA())
        {
            await scope.Funnel.RetractAsync(itemId, FunnelHarness.Controller);
            await scope.Funnel.SoftDeleteAsync(itemId, FunnelHarness.Controller);
        }

        takedowns.Calls.Should().ContainSingle("deleting a retracted item tells no observer: the post is already hidden");
        (await SteeringActionsAsync(harness)).Should().ContainSingle();
    }

    [Fact]
    public async Task APostStaffAlreadyTookDown_StaysAsItIs_WithNoEvent()
    {
        using var harness = Create(out _);
        var (itemId, postId) = await PublishPairedAsync(harness);
        var handStamp = FunnelHarness.ScenarioStart.AddMinutes(-30);
        using (var scope = harness.InA())
        {
            var post = await scope.Db.Posts.SingleAsync(candidate => candidate.Id == postId);
            post.DeletedAt = handStamp;
            await scope.Db.SaveChangesAsync();
        }

        using (var scope = harness.InA())
        {
            await scope.Funnel.RetractAsync(itemId, FunnelHarness.Controller);
        }

        (await PostAsync(harness, postId)).DeletedAt.Should().Be(handStamp, "the hand takedown's stamp never moves");
        harness.Broadcaster.RemovedPosts.Should().BeEmpty();
        (await SteeringActionsAsync(harness)).Should().BeEmpty("nothing happened, so nothing is recorded");
    }

    [Fact]
    public async Task Retract_TouchesOnlyThePairedPost()
    {
        using var harness = Create(out _);
        var (itemId, postId) = await PublishPairedAsync(harness);
        var other = await AddPostAsync(harness, harness.ExerciseId);

        using (var scope = harness.InA())
        {
            await scope.Funnel.RetractAsync(itemId, FunnelHarness.Controller);
        }

        (await PostAsync(harness, postId)).DeletedAt.Should().NotBeNull();
        (await PostAsync(harness, other)).DeletedAt.Should().BeNull("only the item's own paired post is hidden");
    }

    [Fact]
    public async Task AnItemWithNoPairedPost_HidesNothing()
    {
        using var harness = Create(out var takedowns);
        var published = await harness.CreatePublishedAsync();

        using (var scope = harness.InA())
        {
            await scope.Funnel.RetractAsync(Guid.Parse(published.Id), FunnelHarness.Controller);
        }

        takedowns.Calls.Should().BeEmpty();
        (await SteeringActionsAsync(harness)).Should().BeEmpty();
    }

    [Fact]
    public async Task OutOfScope_TheObserverHidesNothing_FailClosed()
    {
        using var harness = Create(out var takedowns);
        var (itemId, postId) = await PublishPairedAsync(harness);
        var item = await harness.ItemAsync(itemId.ToString());

        foreach (Guid? ambient in new Guid?[] { harness.OtherExerciseId, Guid.Empty, null })
        {
            using var scope = harness.In(ambient);
            var observer = scope.Services.GetServices<IContentPublishedObserver>().OfType<PairedPostLifecycleObserver>().Single();
            await observer.OnRetractedAsync(item);
        }

        takedowns.Calls.Should().BeEmpty("another exercise's scope, or none, never reaches the takedown");
        (await PostAsync(harness, postId)).DeletedAt.Should().BeNull();
        (await SteeringActionsAsync(harness)).Should().BeEmpty();
    }

    [Fact]
    public async Task APairedPostIdFromAnotherExercise_IsNeverTouched_IDOR()
    {
        using var harness = Create(out var takedowns);
        var (itemId, _) = await PublishPairedAsync(harness);
        var foreignPost = await AddPostAsync(harness, harness.OtherExerciseId);
        using (var scope = harness.InA())
        {
            var item = await scope.Db.ContentItems.SingleAsync(candidate => candidate.Id == itemId);
            item.PairedPostId = foreignPost; // a forged link to exercise B's post
            await scope.Db.SaveChangesAsync();
        }

        using (var scope = harness.InA())
        {
            await scope.Funnel.RetractAsync(itemId, FunnelHarness.Controller);
        }

        takedowns.Calls.Should().ContainSingle().Which.Should().Be(foreignPost, "the takedown ran in A's scope");
        (await PostAsync(harness, foreignPost)).DeletedAt.Should().BeNull("B's post does not resolve in A's scope");
        harness.Broadcaster.RemovedPosts.Should().BeEmpty();
        (await SteeringActionsAsync(harness)).Should().BeEmpty();
    }

    [Fact]
    public async Task AStaffSession_IsTheActor()
    {
        var staffUserId = Guid.NewGuid();
        using var harness = Create(out var takedowns, services => services.AddScoped<ICurrentStaffSessionAccessor>(_ => new FixedStaffSession(staffUserId)));
        var (itemId, _) = await PublishPairedAsync(harness);

        using (var scope = harness.InA())
        {
            (await scope.Funnel.RetractAsync(itemId, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var hide = (await SteeringActionsAsync(harness)).Should().ContainSingle().Which;
        hide.Actor.Kind.Should().Be("system");
        hide.Actor.ActingHumanId.Should().Be(staffUserId.ToString(), "a staff request is attributed to its staff user");
        takedowns.StaffUserIds.Should().ContainSingle().Which.Should().Be(
            staffUserId, "the takedown record names the staff user whose session retracted the item (story 07)");
    }

    [Fact]
    public async Task WithNoStaffSession_TheTakedownRecordNamesNobody_NeverThePublisher()
    {
        // Evaluation-timeline story 07 (cold review): an automated retract has no staff session. The steering_action keeps
        // the item's provenance, but the post_taken_down record must not name the publisher as the person who took the
        // post down, even when the item's acting human is a GUID that looks like a staff user id.
        var publisher = Guid.NewGuid();
        using var harness = Create(out var takedowns);
        var (itemId, _) = await PublishPairedAsync(harness);
        using (var scope = harness.InA())
        {
            var item = await scope.Db.ContentItems.SingleAsync(candidate => candidate.Id == itemId);
            item.ActingHumanId = publisher.ToString();
            await scope.Db.SaveChangesAsync();
        }

        using (var scope = harness.InA())
        {
            (await scope.Funnel.RetractAsync(itemId, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        takedowns.StaffUserIds.Should().ContainSingle().Which.Should().BeNull(
            "no staff session made the change, so the takedown record names nobody");
    }

    [Fact]
    public async Task AnInjectItemWithNoInjectId_FallsBackToAController()
    {
        using var harness = Create(out _);
        var (itemId, _) = await PublishPairedAsync(harness);
        using (var scope = harness.InA())
        {
            var item = await scope.Db.ContentItems.SingleAsync(candidate => candidate.Id == itemId);
            item.Origin = ChannelVocabulary.OriginInject;
            item.InjectId = null;
            await scope.Db.SaveChangesAsync();
        }

        using (var scope = harness.InA())
        {
            await scope.Funnel.RetractAsync(itemId, FunnelHarness.Controller);
        }

        var hide = (await SteeringActionsAsync(harness)).Should().ContainSingle().Which;
        hide.Origin.Should().BeNull("the inject provenance without an inject id became a controller attribution");
        hide.InjectId.Should().BeNull();
        hide.Actor.ActingHumanId.Should().Be(FunnelHarness.Controller.ActingHumanId);
    }

    [Fact]
    public async Task AFailingTakedown_NeverFailsTheRetract()
    {
        using var harness = Create(out var takedowns);
        takedowns.Throw = true;
        var (itemId, postId) = await PublishPairedAsync(harness);

        using (var scope = harness.InA())
        {
            (await scope.Funnel.RetractAsync(itemId, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        (await harness.ItemAsync(itemId.ToString())).Status.Should().Be(ChannelVocabulary.StatusRetracted);
        (await PostAsync(harness, postId)).DeletedAt.Should().BeNull();
        (await SteeringActionsAsync(harness)).Should().BeEmpty();
    }

    [Fact]
    public async Task WithNoTakedownRegistered_TheRetractStillSucceeds()
    {
        using var harness = PairedPostWorld.Create(services => services.RemoveAll<IPairedPostTakedown>());
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync();
        await PairedPostWorld.PublishPairedAsync(harness, draft.Id);

        using var scope = harness.InA();
        (await scope.Funnel.RetractAsync(Guid.Parse(draft.Id), FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
    }

    [Fact]
    public void TheObserver_RejectsNullCollaborators()
    {
        var scopes = new ServiceCollection().BuildServiceProvider().GetRequiredService<IServiceScopeFactory>();
        var context = new ExerciseContext();
        var logger = NullLogger<PairedPostLifecycleObserver>.Instance;

        FluentActions.Invoking(() => new PairedPostLifecycleObserver(null!, context, logger)).Should().Throw<ArgumentNullException>();
        FluentActions.Invoking(() => new PairedPostLifecycleObserver(scopes, null!, logger)).Should().Throw<ArgumentNullException>();
        FluentActions.Invoking(() => new PairedPostLifecycleObserver(scopes, context, null!)).Should().Throw<ArgumentNullException>();
    }

    internal static FunnelHarness Create(out TakedownRecorder takedowns, Action<IServiceCollection>? configure = null)
    {
        var recorder = new TakedownRecorder();
        takedowns = recorder;
        return PairedPostWorld.Create(services =>
        {
            services.AddSingleton(recorder);
            services.RemoveAll<IPairedPostTakedown>();
            services.AddScoped<IPairedPostTakedown, InMemoryPairedPostTakedown>();
            configure?.Invoke(services);
        });
    }

    internal static async Task<(Guid ItemId, Guid PostId)> PublishPairedAsync(FunnelHarness harness)
    {
        await PairedPostWorld.PairAsync(harness, harness.OutletId);
        var draft = await harness.CreateAsync();
        (await PairedPostWorld.PublishPairedAsync(harness, draft.Id)).SideEffectWarnings.Should().BeNull();
        var item = await harness.ItemAsync(draft.Id);
        return (item.Id, item.PairedPostId!.Value);
    }

    private static async Task<Post> PostAsync(FunnelHarness harness, Guid postId)
    {
        using var scope = harness.InA();
        return await scope.Db.Posts.IgnoreQueryFilters().AsNoTracking().SingleAsync(post => post.Id == postId);
    }

    private static async Task<Guid> AddPostAsync(FunnelHarness harness, Guid exerciseId)
    {
        using var scope = harness.In(exerciseId);
        var post = new Post
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            AuthorPersonaId = Guid.NewGuid(),
            Body = "unrelated post",
            CreatedScenarioTime = FunnelHarness.ScenarioStart,
            Origin = "participant",
            ActingHumanId = "human-other",
            CreatedWallClock = FunnelHarness.WallStart,
        };
        scope.Db.Posts.Add(post);
        await scope.Db.SaveChangesAsync();
        return post.Id;
    }

    private static async Task<List<TelemetryEvent>> SteeringActionsAsync(FunnelHarness harness) =>
        (await PairedPostWorld.AllEventsAsync(harness)).Where(e => e.EventType == "steering_action").ToList();

    private sealed class FixedStaffSession(Guid staffUserId) : ICurrentStaffSessionAccessor
    {
        public Task<CurrentStaffSession?> GetCurrentStaffSessionAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult<CurrentStaffSession?>(new CurrentStaffSession { SessionId = Guid.NewGuid(), StaffUserId = staffUserId });
    }
}

/// <summary>Records every takedown call (shared across scopes) and can be told to fail.</summary>
internal sealed class TakedownRecorder
{
    public List<Guid> Calls { get; } = [];

    /// <summary>The staff user id each call recorded as the person who took the post down (story 07).</summary>
    public List<Guid?> StaffUserIds { get; } = [];

    public bool Throw { get; set; }
}

/// <summary>
/// Social's takedown rules on the in-memory provider (which has no <c>ExecuteUpdate</c>): the post is looked up through the
/// scoped set (another exercise's id is not found), an already-down post is a no-op, and a live one is stamped and
/// announced with <c>PostRemoved</c> to its exercise.
/// </summary>
internal sealed class InMemoryPairedPostTakedown(
    PulseDbContext db, IExerciseContext exerciseContext, IFeedBroadcaster broadcaster, TakedownRecorder recorder) : IPairedPostTakedown
{
    public async Task<PostTakedownResult> TakeDownAsync(Guid postId, Guid? staffUserId, CancellationToken cancellationToken = default)
    {
        recorder.Calls.Add(postId);
        recorder.StaffUserIds.Add(staffUserId);
        if (recorder.Throw)
        {
            throw new InvalidOperationException("takedown down");
        }

        if (exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return PostTakedownResult.ScopeUnresolved();
        }

        var post = await db.Posts.SingleOrDefaultAsync(candidate => candidate.Id == postId, cancellationToken);
        if (post is null)
        {
            return PostTakedownResult.NotFound();
        }

        if (post.DeletedAt is not null)
        {
            return PostTakedownResult.AlreadyRemoved();
        }

        post.DeletedAt = post.CreatedScenarioTime.AddMinutes(5);
        await db.SaveChangesAsync(cancellationToken);
        await broadcaster.BroadcastPostRemovedAsync(exerciseId, postId, CancellationToken.None);
        return PostTakedownResult.Removed(post.DeletedAt.Value);
    }
}

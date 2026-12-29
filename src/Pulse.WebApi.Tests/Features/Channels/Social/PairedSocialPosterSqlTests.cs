namespace Pulse.WebApi.Tests.Features.Channels.Social;

using System;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Social;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Features.Social;
using Pulse.WebApi.Features.Social.Moderation;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Xunit;

/// <summary>
/// channels-foundation story 18 against REAL SQL Server: two racing paired publishes commit once and post once, and the
/// post, its <c>post</c> event and its <c>content_share</c> event land in one transaction (the in-memory provider has none).
/// Gate-1 decision 1: the retract hide runs Social's REAL takedown here (its atomic update needs a relational store).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PairedSocialPosterSqlTests
{
    private readonly MsSqlContainerFixture _fixture;

    public PairedSocialPosterSqlTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task TwoSimultaneousPairedPublishes_PostOnce_WithOnePostEventAndOneContentShare()
    {
        var (exerciseId, item, personaId) = await SeedAsync();
        var broadcaster = new RecordingBroadcaster();
        var parked = new TestGate(ContentPublishGateDecision.Allow()) { Entered = new(), Release = new() };
        var options = new PublishOptions { PairedPost = new PairedPostOptions() };
        await using var firstDb = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId });
        await using var secondDb = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId });

        var racing = Funnel(firstDb, exerciseId, broadcaster, parked).PublishAsync(item.Id, options, FunnelHarness.Controller);
        await parked.Entered.Task;
        var won = await Funnel(secondDb, exerciseId, broadcaster, gate: null).PublishAsync(item.Id, options, FunnelHarness.Controller);
        parked.Release.SetResult();
        var lost = await racing;

        won.Outcome.Should().Be(ContentPublishOutcome.Ok);
        won.SideEffectWarnings.Should().BeNull();
        lost.Outcome.Should().Be(ContentPublishOutcome.Conflict);

        await using var read = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId });
        var post = (await read.Posts.AsNoTracking().ToListAsync()).Should().ContainSingle("at most one paired post per item").Which;
        post.AuthorPersonaId.Should().Be(personaId);
        (await read.ContentItems.AsNoTracking().SingleAsync(candidate => candidate.Id == item.Id)).PairedPostId.Should().Be(post.Id);

        var events = await read.TelemetryEvents.AsNoTracking().ToListAsync();
        events.Count(e => e.EventType == "post").Should().Be(1);
        events.Count(e => e.EventType == ChannelTelemetryEventTypes.ContentShare).Should().Be(1);
        events.Count(e => e.EventType == ChannelTelemetryEventTypes.ContentPublished).Should().Be(1, "the loser's event rolled back");
    }

    [RequiresDockerFact]
    public async Task ThePairedPost_IsInvisibleToAnotherExercise_OnRealSql()
    {
        var (exerciseId, item, _) = await SeedAsync();
        await using (var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId }))
        {
            var result = await Funnel(db, exerciseId, new RecordingBroadcaster(), gate: null)
                .PublishAsync(item.Id, new PublishOptions { PairedPost = new PairedPostOptions() }, FunnelHarness.Controller);
            result.SideEffectWarnings.Should().BeNull();
        }

        await using var other = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = Guid.NewGuid() });
        (await other.Posts.CountAsync()).Should().Be(0, "another exercise sees none of it");
        await using var unscoped = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = null });
        (await unscoped.Posts.CountAsync()).Should().Be(0, "an unresolved scope sees nothing (fail closed)");
        await using var all = _fixture.CreateContext();
        (await all.Posts.IgnoreQueryFilters().CountAsync(post => post.ExerciseId == exerciseId))
            .Should().Be(1, "the row exists, so those zeros are the filter closing the door");
    }

    [RequiresDockerFact]
    public async Task ARetract_HidesThePairedPost_ThroughTheRealTakedown_AndNeverAnotherExercisesPost()
    {
        var (exerciseA, itemA, _) = await SeedAsync();
        var (exerciseB, itemB, _) = await SeedAsync();
        var broadcaster = new RecordingBroadcaster();
        var postA = await PublishPairedAsync(exerciseA, itemA, broadcaster);
        var postB = await PublishPairedAsync(exerciseB, itemB, broadcaster);
        using var provider = ObserverServices(broadcaster);

        await RetractHideAsync(provider, exerciseA, itemA.Id);

        await using var all = _fixture.CreateContext();
        var hiddenA = await all.Posts.IgnoreQueryFilters().AsNoTracking().SingleAsync(post => post.Id == postA);
        hiddenA.DeletedAt.Should().NotBeNull("the retract hid A's paired post (soft delete; the row stays)");
        (await all.Posts.IgnoreQueryFilters().AsNoTracking().SingleAsync(post => post.Id == postB))
            .DeletedAt.Should().BeNull("B's post is never touched");
        broadcaster.RemovedPosts.Should().ContainSingle().Which.Should().Be((exerciseA, postA));
        var hides = await all.TelemetryEvents.IgnoreQueryFilters().AsNoTracking()
            .Where(e => e.EventType == "steering_action" && (e.ExerciseId == exerciseA || e.ExerciseId == exerciseB))
            .ToListAsync();
        hides.Should().ContainSingle("one event for the one hide").Which.ExerciseId.Should().Be(exerciseA);
        hides[0].ScenarioTime.Should().Be(hiddenA.DeletedAt!.Value, "the event carries the takedown's scenario stamp");

        // Evaluation-timeline story 07: the hide went through Social's takedown, so it also carries the server's own
        // post_taken_down record (category other), in A only, at the same scenario stamp and in A's zone.
        var records = await all.TelemetryEvents.IgnoreQueryFilters().AsNoTracking()
            .Where(e => e.EventType == PostTakedownService.TakenDownEventType && (e.ExerciseId == exerciseA || e.ExerciseId == exerciseB))
            .ToListAsync();
        var record = records.Should().ContainSingle("one takedown record for the one hide").Subject;
        record.ExerciseId.Should().Be(exerciseA);
        record.Target!.EntityId.Should().Be(postA.ToString());
        record.ScenarioTime.Should().Be(hiddenA.DeletedAt!.Value);
        record.TimeZone.Should().Be("America/Chicago");
        record.Payload.Should().Be("{\"category\":\"other\"}");

        // A second hide (a delete after the retract, or a repeat) is the takedown's idempotent no-op: no second event.
        await RetractHideAsync(provider, exerciseA, itemA.Id);
        (await all.TelemetryEvents.IgnoreQueryFilters().CountAsync(e => e.EventType == "steering_action" && e.ExerciseId == exerciseA))
            .Should().Be(1);
        (await all.TelemetryEvents.IgnoreQueryFilters().CountAsync(
                e => e.EventType == PostTakedownService.TakenDownEventType && e.ExerciseId == exerciseA))
            .Should().Be(1, "nor a second takedown record");
    }

    [RequiresDockerFact]
    public async Task AForgedPairedPostId_FromAnotherExercise_IsNotFound_OnRealSql()
    {
        var (exerciseA, itemA, _) = await SeedAsync();
        var (exerciseB, itemB, _) = await SeedAsync();
        var broadcaster = new RecordingBroadcaster();
        await PublishPairedAsync(exerciseA, itemA, broadcaster);
        var postB = await PublishPairedAsync(exerciseB, itemB, broadcaster);
        await using (var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseA }))
        {
            var item = await db.ContentItems.SingleAsync(candidate => candidate.Id == itemA.Id);
            item.PairedPostId = postB;
            await db.SaveChangesAsync();
        }

        using var provider = ObserverServices(broadcaster);
        await RetractHideAsync(provider, exerciseA, itemA.Id);

        await using var all = _fixture.CreateContext();
        (await all.Posts.IgnoreQueryFilters().AsNoTracking().SingleAsync(post => post.Id == postB))
            .DeletedAt.Should().BeNull("B's post does not resolve in A's scope (IDOR)");
        broadcaster.RemovedPosts.Should().BeEmpty();
    }

    private async Task<Guid> PublishPairedAsync(Guid exerciseId, ContentItem item, RecordingBroadcaster broadcaster)
    {
        await using var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId });
        var result = await Funnel(db, exerciseId, broadcaster, gate: null)
            .PublishAsync(item.Id, new PublishOptions { PairedPost = new PairedPostOptions() }, FunnelHarness.Controller);
        result.SideEffectWarnings.Should().BeNull();
        return (await db.ContentItems.AsNoTracking().SingleAsync(candidate => candidate.Id == item.Id)).PairedPostId!.Value;
    }

    /// <summary>The observer's own-scope services over real SQL: the real moderation takedown behind the seam.</summary>
    private ServiceProvider ObserverServices(RecordingBroadcaster broadcaster)
    {
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton<IExerciseClock>(new ExerciseClockService(TimeProvider.System));
        services.AddScoped<ExerciseContext>();
        services.AddScoped<IExerciseContext>(provider => provider.GetRequiredService<ExerciseContext>());
        services.AddScoped<IOrganizationContext>(_ => new OrganizationContext { CurrentOrganizationId = Organization.DefaultOrganizationId });
        services.AddScoped(provider => _fixture.CreateContext(
            provider.GetRequiredService<IExerciseContext>(), provider.GetRequiredService<IOrganizationContext>()));
        services.AddSingleton<IFeedBroadcaster>(broadcaster);
        services.AddPairedSocialPoster();
        return services.BuildServiceProvider();
    }

    private async Task RetractHideAsync(ServiceProvider provider, Guid exerciseId, Guid itemId)
    {
        await using var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId });
        var item = await db.ContentItems.AsNoTracking().SingleAsync(candidate => candidate.Id == itemId);
        item.Status = ChannelVocabulary.StatusRetracted;
        var observer = new PairedPostLifecycleObserver(
            provider.GetRequiredService<IServiceScopeFactory>(),
            new ExerciseContext { CurrentExerciseId = exerciseId },
            NullLogger<PairedPostLifecycleObserver>.Instance);
        await observer.OnRetractedAsync(item);
    }

    private async Task<(Guid ExerciseId, ContentItem Item, Guid PersonaId)> SeedAsync()
    {
        var exerciseId = Guid.NewGuid();
        var persona = new Persona { Id = Guid.NewGuid(), ExerciseId = exerciseId, Handle = $"@n{exerciseId:N}"[..20], DisplayName = "Newsline 7", Kind = "organization" };
        var outlet = ChannelRows.Outlet(exerciseId);
        outlet.PairedPersonaId = persona.Id;
        var item = ChannelRows.ContentItem(exerciseId, outlet.Id);
        item.Version = 1;
        await using var seed = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId });
        seed.Exercises.Add(new Exercise
        {
            OrganizationId = Organization.DefaultOrganizationId,
            Id = exerciseId,
            Name = $"Paired {exerciseId:N}",
            Hostname = $"paired-{exerciseId:N}.example.com",
            TimeZone = "America/Chicago",
            Status = "live",
        });
        seed.Personas.Add(persona);
        seed.Outlets.Add(outlet);
        seed.ContentItems.Add(item);
        await seed.SaveChangesAsync();
        return (exerciseId, item, persona.Id);
    }

    private static ContentPublishService Funnel(
        PulseDbContext db, Guid exerciseId, RecordingBroadcaster broadcaster, IContentPublishGate? gate)
    {
        var scope = new ExerciseContext { CurrentExerciseId = exerciseId };
        var article = new TestKindDescriptor("article", "news", ISanitizerProfileRegistry.RichBasic);
        var poster = new PairedSocialPoster(
            db, scope, new FunnelPairedPostPublisher(new PostIngestService(db, scope, broadcaster)), new ExerciseFactsReader(db));
        return new(
            db,
            scope,
            broadcaster,
            new SanitizerProfileRegistry(),
            new ContentProjector(db, [article]),
            new ServiceCollection().BuildServiceProvider(),
            descriptors: [article],
            gates: gate is null ? [] : [gate],
            pairedPoster: poster);
    }
}

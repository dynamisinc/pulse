namespace Pulse.WebApi.Tests.Features.Channels.Social;

using System;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Social;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Social;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Xunit;

/// <summary>
/// channels-foundation story 18 against REAL SQL Server: two racing paired publishes commit once and post once, and the
/// post, its <c>post</c> event and its <c>content_share</c> event land in one transaction (the in-memory provider has none).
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

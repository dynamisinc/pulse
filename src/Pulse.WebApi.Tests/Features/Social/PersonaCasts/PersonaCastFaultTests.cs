namespace Pulse.WebApi.Tests.Features.Social.PersonaCasts;

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Social.PersonaCasts;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Social.AvatarLibrary;
using Pulse.WebApi.Tests.Features.Social.PersonaAdmin;
using Xunit;
using static Pulse.WebApi.Tests.Features.Social.PersonaCasts.PersonaCastTestWorld;

/// <summary>
/// persona-management 02 (#54) review folds: the cast seed and the cast edits under failure. A template the create rules
/// refuse is a skip, not a 500; an avatar storage outage never fails a seed; a lost handle race leaves no copied avatar;
/// a rolled-back seed deletes the avatar blobs it copied; a running-loop fault after the commit still answers 200; and a
/// concurrent membership edit is a 409 with words. CI-only (<see cref="RequiresDockerFactAttribute"/>); the
/// save-failure classification is <see cref="PersonaCastSaveFailureTests"/>.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PersonaCastFaultTests
{
    private readonly MsSqlContainerFixture _fixture;

    public PersonaCastFaultTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task Seed_ATemplateTheCreateRulesRefuse_IsSkipped_AndTheOthersAreCreated()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var exerciseId = await world.Library.SeedExerciseAsync("build");
        var good = Handle("good");
        var bad = $"bad-{Guid.NewGuid():N}"[..12]; // A hyphen: the persona handle rule refuses it.
        var tBad = await world.SeedTemplateAsync(world.OrganizationId, bad);
        var tGood = await world.SeedTemplateAsync(world.OrganizationId, good);
        var castId = await world.SeedCastAsync(world.OrganizationId, [tBad, tGood]);
        using var factory = new PersonaAdminSeeder(_fixture).CreateFactory();
        using var client = ClientFor(factory, exerciseId, await world.ExerciseTokenAsync(exerciseId));

        var response = await SeedAsync(client, castId);

        response.StatusCode.Should().Be(HttpStatusCode.OK, "one template the rules refuse never blocks the whole cast");
        var body = await ReadAsync(response);
        body.GetProperty("created").EnumerateArray().Select(c => c.GetProperty("handle").GetString()).Should().Equal(good);
        var skip = body.GetProperty("skipped").EnumerateArray().Should().ContainSingle().Subject;
        skip.GetProperty("templateId").GetGuid().Should().Be(tBad);
        skip.GetProperty("handle").GetString().Should().Be(bad);
        skip.GetProperty("reason").GetString().Should().Be(PersonaCastMessages.SkipTemplateNotCreatable)
            .And.Be("template could not be created");
        (await world.PersonasAsync(exerciseId)).Select(p => p.Handle).Should().Equal(good);
    }

    [RequiresDockerFact]
    public async Task Seed_AnAvatarStorageFailure_NeverFailsTheSeed_ThePersonasAreCreatedWithoutAvatars()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var exerciseId = await world.Library.SeedExerciseAsync("build");
        var first = Handle("first");
        var second = Handle("second");
        var castId = await world.SeedCastAsync(world.OrganizationId,
        [
            await world.SeedTemplateAsync(world.OrganizationId, first, avatarLibraryId: AvatarLibraryWebApplicationFactory.AgencyId),
            await world.SeedTemplateAsync(world.OrganizationId, second, "citizen", "nano", avatarLibraryId: AvatarLibraryWebApplicationFactory.CitizenId),
        ]);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        factory.Store.SaveFault = new IOException("blob service unavailable");
        using var client = factory.ClientFor(HostOf(exerciseId), await world.ExerciseTokenAsync(exerciseId));

        var response = await SeedAsync(client, castId);

        response.StatusCode.Should().Be(HttpStatusCode.OK, "an avatar copy failure is 'no avatar', never a failed seed");
        (await ReadAsync(response)).GetProperty("created").GetArrayLength().Should().Be(2);
        var personas = await world.PersonasAsync(exerciseId);
        personas.Select(p => p.Handle).Should().BeEquivalentTo([first, second]);
        personas.Should().OnlyContain(p => p.AvatarMediaId == null);
        (await AvatarLibraryTestSupport.ExerciseMediaAsync(_fixture, exerciseId)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task Seed_LosingAHandleRace_SkipsTheTemplate_AndLeavesNoCopiedAvatarBehind()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var exerciseId = await world.Library.SeedExerciseAsync("build");
        var kept = Handle("kept");
        var raced = Handle("raced");
        var tKept = await world.SeedTemplateAsync(world.OrganizationId, kept, avatarLibraryId: AvatarLibraryWebApplicationFactory.AgencyId);
        var tRaced = await world.SeedTemplateAsync(world.OrganizationId, raced, avatarLibraryId: AvatarLibraryWebApplicationFactory.CitizenId);
        var castId = await world.SeedCastAsync(world.OrganizationId, [tKept, tRaced]);
        var racer = new TakeHandleBeforeInsert(_fixture, exerciseId, raced);
        var token = await world.ExerciseTokenAsync(exerciseId);

        using var baseFactory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        await using var factory = WithInterceptor(baseFactory, racer);
        using var client = HostClient(factory, exerciseId, token);

        var response = await SeedAsync(client, castId);

        racer.Fired.Should().BeTrue("another writer took the handle after the seed's pre-check and avatar copy");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await ReadAsync(response);
        body.GetProperty("created").EnumerateArray().Select(c => c.GetProperty("handle").GetString()).Should().Equal(kept);
        var skip = body.GetProperty("skipped").EnumerateArray().Should().ContainSingle().Subject;
        skip.GetProperty("templateId").GetGuid().Should().Be(tRaced);
        skip.GetProperty("reason").GetString().Should().Be("already in this exercise");

        var keptPersona = (await world.PersonasAsync(exerciseId)).Single(p => p.Handle == kept);
        var media = await AvatarLibraryTestSupport.ExerciseMediaAsync(_fixture, exerciseId);
        media.Should().ContainSingle("the raced template's avatar copy was deleted again")
            .Which.Id.Should().Be(keptPersona.AvatarMediaId!.Value);
        baseFactory.Store.Blobs.Keys.Where(name => name.StartsWith($"{exerciseId:D}/", StringComparison.Ordinal))
            .Should().Equal([media[0].BlobName], "no orphan blob is left for the raced copy");
    }

    [RequiresDockerFact]
    public async Task Seed_RolledBack_DeletesTheAvatarBlobsItCopied_AndKeepsNoMediaRow()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var exerciseId = await world.Library.SeedExerciseAsync("build");
        var first = Handle("first");
        var boom = Handle("boom");
        var castId = await world.SeedCastAsync(world.OrganizationId,
        [
            await world.SeedTemplateAsync(world.OrganizationId, first, avatarLibraryId: AvatarLibraryWebApplicationFactory.AgencyId),
            await world.SeedTemplateAsync(world.OrganizationId, boom, avatarLibraryId: AvatarLibraryWebApplicationFactory.CitizenId),
        ]);
        var failer = new FailOnPersonaInsert(boom);
        var token = await world.ExerciseTokenAsync(exerciseId);

        using var baseFactory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        await using var factory = WithInterceptor(baseFactory, failer);
        using var client = HostClient(factory, exerciseId, token);

        HttpStatusCode? status = null;
        try
        {
            status = (await SeedAsync(client, castId)).StatusCode;
        }
        catch (InvalidOperationException)
        {
            // The test server may rethrow the unhandled exception to the caller instead of answering 500.
        }

        failer.Fired.Should().BeTrue("the second create failed after both avatars were copied");
        status.Should().NotBe(HttpStatusCode.OK);
        (await world.PersonasAsync(exerciseId)).Should().BeEmpty("one transaction: every create rolled back");
        (await AvatarLibraryTestSupport.ExerciseMediaAsync(_fixture, exerciseId)).Should().BeEmpty("the copies' rows rolled back too");
        baseFactory.Store.Blobs.Keys.Should().NotContain(
            name => name.StartsWith($"{exerciseId:D}/", StringComparison.Ordinal),
            "the blobs copied during the rolled-back seed are deleted");
    }

    [RequiresDockerFact]
    public async Task Seed_WhenTheRunningLoopFaultsAfterTheCommit_StillAnswers200_AndKeepsTheCommittedSwitch()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var exerciseId = await world.Library.SeedExerciseAsync("staged");
        var newcomer = Handle("newcomer");
        var castId = await world.SeedCastAsync(world.OrganizationId, [await world.SeedTemplateAsync(world.OrganizationId, newcomer, "citizen", "micro")]);
        var token = await world.ExerciseTokenAsync(exerciseId);

        using var baseFactory = new PersonaAdminSeeder(_fixture).CreateFactory();
        await using var factory = baseFactory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            // The loop host would enumerate the faulting registry on its own timer; only the seed's read is under test.
            foreach (var hosted in services.Where(d => d.ServiceType == typeof(IHostedService) && d.ImplementationType == typeof(ReactionLoopHost)).ToList())
            {
                services.Remove(hosted);
            }

            services.RemoveAll<IReactionLoopRegistry>();
            services.AddSingleton<IReactionLoopRegistry, FaultingLoopRegistry>();
        }));
        using var client = HostClient(factory, exerciseId, token);

        var response = await SeedAsync(client, castId, includeInAiCast: true);

        response.StatusCode.Should().Be(HttpStatusCode.OK, "the seed committed; a loop fault after it is logged, not a 500");
        (await ReadAsync(response)).GetProperty("created").GetArrayLength().Should().Be(1);
        (await world.PersonasAsync(exerciseId)).Should().ContainSingle().Which.Castable.Should().BeTrue("the switch is committed");
        baseFactory.Logs.Entries.Should().Contain(entry =>
            entry.Level == LogLevel.Warning && entry.Message.Contains(exerciseId.ToString(), StringComparison.Ordinal));
    }

    [RequiresDockerFact]
    public async Task Patch_AConcurrentEditAddingTheSameTemplate_Is409_WithWords_NotA500()
    {
        var world = await PersonaCastTestWorld.SeedAsync(_fixture);
        var a = await world.SeedTemplateAsync(world.OrganizationId, Handle("a"));
        var b = await world.SeedTemplateAsync(world.OrganizationId, Handle("b"));
        var castId = await world.SeedCastAsync(world.OrganizationId, [a]);
        var racer = new AddMemberBeforeInsert(_fixture, castId, b);
        var token = await world.Library.OrgAdminTokenAsync();

        using var baseFactory = new PersonaAdminSeeder(_fixture).CreateFactory();
        await using var factory = WithInterceptor(baseFactory, racer);
        using var client = factory.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri($"http://{world.Library.Host}/") });
        client.DefaultRequestHeaders.Authorization = new("Bearer", token);

        var response = await PersonaLibrary.PersonaLibraryHttp.SendAsync(
            client, HttpMethod.Patch, $"/api/staff/persona-casts/{castId}", new Dictionary<string, object?> { ["templateIds"] = new[] { a, b } });

        racer.Fired.Should().BeTrue("the other edit's member row landed first");
        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await PersonaAdminHttp.ReadMessageAsync(response)).Should().Be(
            "This cast was changed by someone else. Reload it and try again.");
    }

    private static WebApplicationFactory<Program> WithInterceptor(WebApplicationFactory<Program> factory, IInterceptor interceptor) =>
        factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(
            services => services.ConfigureDbContext<PulseDbContext>(options => options.AddInterceptors(interceptor))));

    private static HttpClient HostClient(WebApplicationFactory<Program> factory, Guid exerciseId, string token)
    {
        var client = factory.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri($"http://{HostOf(exerciseId)}") });
        client.DefaultRequestHeaders.Authorization = new("Bearer", token);
        return client;
    }

    /// <summary>Throws when a save would insert a persona with the given handle (a mid-seed failure).</summary>
    private sealed class FailOnPersonaInsert : SaveChangesInterceptor
    {
        private readonly string _handle;
        private int _fired;

        public FailOnPersonaInsert(string handle) => _handle = handle;

        public bool Fired => Volatile.Read(ref _fired) == 1;

        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            var hit = eventData.Context?.ChangeTracker.Entries<Persona>()
                .Any(entry => entry.State == EntityState.Added && string.Equals(entry.Entity.Handle, _handle, StringComparison.Ordinal));
            if (hit == true)
            {
                Interlocked.Exchange(ref _fired, 1);
                throw new InvalidOperationException("Simulated failure mid-seed.");
            }

            return base.SavingChangesAsync(eventData, result, cancellationToken);
        }
    }

    /// <summary>
    /// Once: just before a save inserts a persona with the given handle, another writer (its own connection) commits a
    /// persona with that handle, so the save loses the race on the unique index.
    /// </summary>
    private sealed class TakeHandleBeforeInsert : SaveChangesInterceptor
    {
        private readonly MsSqlContainerFixture _fixture;
        private readonly Guid _exerciseId;
        private readonly string _handle;
        private int _fired;

        public TakeHandleBeforeInsert(MsSqlContainerFixture fixture, Guid exerciseId, string handle)
        {
            _fixture = fixture;
            _exerciseId = exerciseId;
            _handle = handle;
        }

        public bool Fired => Volatile.Read(ref _fired) == 1;

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            var hit = eventData.Context?.ChangeTracker.Entries<Persona>()
                .Any(entry => entry.State == EntityState.Added && string.Equals(entry.Entity.Handle, _handle, StringComparison.Ordinal));
            if (hit == true && Interlocked.Exchange(ref _fired, 1) == 0)
            {
                await using var other = _fixture.CreateContext();
                other.Personas.Add(new Persona
                {
                    Id = Guid.NewGuid(),
                    ExerciseId = _exerciseId,
                    DisplayName = "The other writer",
                    Handle = _handle,
                    Kind = "org",
                    PersonaType = "agency",
                    AudienceBand = "nano",
                    AudienceMagnitude = 7,
                    Castable = false,
                });
                await other.SaveChangesAsync(cancellationToken);
            }

            return await base.SavingChangesAsync(eventData, result, cancellationToken);
        }
    }

    /// <summary>Once: just before a save inserts the given member row, another writer commits the same row.</summary>
    private sealed class AddMemberBeforeInsert : SaveChangesInterceptor
    {
        private readonly MsSqlContainerFixture _fixture;
        private readonly Guid _castId;
        private readonly Guid _templateId;
        private int _fired;

        public AddMemberBeforeInsert(MsSqlContainerFixture fixture, Guid castId, Guid templateId)
        {
            _fixture = fixture;
            _castId = castId;
            _templateId = templateId;
        }

        public bool Fired => Volatile.Read(ref _fired) == 1;

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            var hit = eventData.Context?.ChangeTracker.Entries<PersonaCastMember>()
                .Any(entry => entry.State == EntityState.Added && entry.Entity.CastId == _castId && entry.Entity.PersonaTemplateId == _templateId);
            if (hit == true && Interlocked.Exchange(ref _fired, 1) == 0)
            {
                await using var other = _fixture.CreateContext();
                other.PersonaCastMembers.Add(new PersonaCastMember { CastId = _castId, PersonaTemplateId = _templateId, Order = 9 });
                await other.SaveChangesAsync(cancellationToken);
            }

            return await base.SavingChangesAsync(eventData, result, cancellationToken);
        }
    }

    /// <summary>A loop registry whose read faults (a running-loop outage after the seed's commit).</summary>
    private sealed class FaultingLoopRegistry : IReactionLoopRegistry
    {
        public IReadOnlyCollection<ReactionLoopRegistration> Active =>
            throw new InvalidOperationException("Simulated loop registry fault.");

        public void Register(ReactionLoopRegistration registration)
        {
        }

        public bool Remove(Guid exerciseId) => false;
    }
}

/// <summary>
/// persona-management 02 (#54) review fold: which cast save failures answer 409. Docker-free (a SqlException cannot be
/// built here; the primary-key race is pinned end to end by
/// <see cref="PersonaCastFaultTests.Patch_AConcurrentEditAddingTheSameTemplate_Is409_WithWords_NotA500"/>).
/// </summary>
public sealed class PersonaCastSaveFailureTests
{
    [Fact]
    public void ClassifySaveFailure_AConcurrencyFailureIsAConcurrentChange_AnUnrelatedFailureIsNotMapped()
    {
        PersonaCastService.ClassifySaveFailure(new DbUpdateConcurrencyException("0 rows affected"))
            .Should().Be(PersonaCastService.SaveFailure.ChangedConcurrently, "an archive / restore / member delete that lost its row is a 409");
        PersonaCastService.ClassifySaveFailure(new DbUpdateException("unrelated", new InvalidOperationException()))
            .Should().Be(PersonaCastService.SaveFailure.None, "anything else still propagates (500)");
    }
}

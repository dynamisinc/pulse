namespace Pulse.WebApi.Tests.Features.ExerciseLifecycleAdmin;

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Pulse.Core.Features.Autonomy.Models;
using Pulse.Core.Features.Autonomy.Services;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Evaluation;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Identity.Enrollments;
using Pulse.WebApi.Tests.Features.Social.AvatarLibrary;
using Xunit;

/// <summary>
/// exercise-build-golive/08 (#581): <c>POST /api/org/exercises/{exerciseId}/delete</c> over the real pipeline and real
/// SQL. The foreign-tenant 404 is proven with every other id route in <see cref="OrgExerciseByIdIsolationTests"/>.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class ExerciseDeleteEndpointTests
{
    private readonly MsSqlContainerFixture _fixture;

    /// <summary>Creates the suite over the shared real-SQL fixture.</summary>
    /// <param name="fixture">The shared migrated database.</param>
    public ExerciseDeleteEndpointTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task Delete_AnExerciseThatNeverRan_RemovesEverythingInIt_AndNothingOfAnother()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        await SetStateAsync(world.OwnExercise.Id, "build");
        await SeedContentAsync(world.OwnExercise.Id, world.OwnOrganizationId);
        await SeedContentAsync(world.OtherExercise.Id, world.OtherOrganizationId);
        var otherBefore = await CountRowsAsync(world.OtherExercise.Id);
        await using var factory = new OrgAdminProbeFactory(_fixture.ConnectionString!);
        using var client = OrgAdminTestWorld.CreateClient(factory, world.Token);

        using var response = await DeleteAsync(client, world.OwnExercise.Id, world.OwnExercise.Name);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await using var read = _fixture.CreateContext();
        (await read.Exercises.AnyAsync(e => e.Id == world.OwnExercise.Id)).Should().BeFalse();
        (await CountRowsAsync(world.OwnExercise.Id)).Should().Be(0);
        (await CountRowsAsync(world.OtherExercise.Id)).Should().Be(otherBefore, "another exercise is never touched");
        (await read.EvaluatorNotes.IgnoreQueryFilters().CountAsync(n => n.ExerciseId == world.OwnExercise.Id))
            .Should().Be(0, "an evaluator's notes go with the exercise they were written in");
        (await read.EvaluatorNotes.IgnoreQueryFilters().CountAsync(n => n.ExerciseId == world.OtherExercise.Id))
            .Should().Be(2, "another exercise's notes stay");
        (await read.StaffUsers.AnyAsync(s => s.Id == world.CallerStaffUserId)).Should().BeTrue("people are the organization's");

        var audit = await read.OrgAuditEvents.IgnoreQueryFilters()
            .SingleAsync(e => e.OrganizationId == world.OwnOrganizationId && e.Kind == ExerciseManagementService.DeletedAuditKind);
        audit.ActorPersonId.Should().Be(world.CallerStaffUserId);
        audit.ExerciseId.Should().Be(world.OwnExercise.Id);
        audit.Payload.Should().Contain("nameHash").And.NotContain(world.OwnExercise.Name);
    }

    [RequiresDockerFact]
    public async Task Delete_AnExerciseThatRan_OrIsNotInBuild_Is409_AndDeletesNothing()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        await using var factory = new OrgAdminProbeFactory(_fixture.ConnectionString!);
        using var client = OrgAdminTestWorld.CreateClient(factory, world.Token);

        foreach (var (status, firstLiveAt) in new (string, DateTimeOffset?)[]
        {
            ("staged", null), ("live", null), ("paused", null), ("completed", null), ("archived", null),
            ("build", DateTimeOffset.UtcNow.AddDays(-1)),
        })
        {
            await SetStateAsync(world.OwnExercise.Id, status, firstLiveAt);

            using var response = await DeleteAsync(client, world.OwnExercise.Id, world.OwnExercise.Name);

            response.StatusCode.Should().Be(HttpStatusCode.Conflict, "{0}, first live {1}", status, firstLiveAt);
            (await response.Content.ReadAsStringAsync()).Should().Contain(ExerciseManagementService.NotDeletableReason);
            (await ExistsAsync(world.OwnExercise.Id)).Should().BeTrue();
        }
    }

    [RequiresDockerFact]
    public async Task Delete_WithoutTheExactName_Is400_AndDeletesNothing()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        await SetStateAsync(world.OwnExercise.Id, "build");
        await using var factory = new OrgAdminProbeFactory(_fixture.ConnectionString!);
        using var client = OrgAdminTestWorld.CreateClient(factory, world.Token);

        foreach (var typed in new[] { null, string.Empty, world.OwnExercise.Name.ToUpperInvariant() })
        {
            using var response = await DeleteAsync(client, world.OwnExercise.Id, typed);
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        (await ExistsAsync(world.OwnExercise.Id)).Should().BeTrue();
    }

    [RequiresDockerFact]
    public async Task Delete_ByAPlannerSignedInToIt_Is409_AndFromAnotherExercise_Works()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.Planner);
        await SetStateAsync(world.OwnExercise.Id, "build");
        await using var factory = new OrgAdminProbeFactory(_fixture.ConnectionString!);
        using var client = OrgAdminTestWorld.CreateClient(factory, world.Token);

        using var inside = await DeleteAsync(client, world.OwnExercise.Id, world.OwnExercise.Name);
        inside.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await inside.Content.ReadAsStringAsync()).Should().Contain(ExerciseManagementService.SignedInToItReason);
        (await ExistsAsync(world.OwnExercise.Id)).Should().BeTrue();

        // A second exercise of the same organization that the planner also plans, and is not signed in to.
        var second = Guid.NewGuid();
        await using (var write = _fixture.CreateContext())
        {
            write.Exercises.Add(new Exercise
            {
                Id = second,
                OrganizationId = world.OwnOrganizationId,
                Name = "Made by mistake",
                TimeZone = "UTC",
                Status = "build",
            });
            await write.SaveChangesAsync();
        }

        // Same organization, but not their exercise: the same bare 404 as another customer's.
        using (var notTheirs = await DeleteAsync(client, second, "Made by mistake"))
        {
            notTheirs.StatusCode.Should().Be(HttpStatusCode.NotFound);
            (await notTheirs.Content.ReadAsStringAsync()).Should().BeEmpty();
            (await ExistsAsync(second)).Should().BeTrue();
        }

        await using (var write = _fixture.CreateContext())
        {
            write.Enrollments.Add(new Enrollment
            {
                Id = Guid.NewGuid(),
                PersonId = world.CallerStaffUserId,
                ExerciseId = second,
                Role = "planner",
                CreatedAt = DateTimeOffset.UtcNow,
            });
            await write.SaveChangesAsync();
        }

        using var outside = await DeleteAsync(client, second, "Made by mistake");
        outside.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await ExistsAsync(second)).Should().BeFalse();
    }

    [RequiresDockerFact]
    public async Task Delete_ByAControllerOrEvaluator_Is403()
    {
        foreach (var role in new[] { ExerciseAdminRoles.Controller, "evaluator" })
        {
            var world = await OrgAdminTestWorld.SeedAsync(_fixture, role);
            await SetStateAsync(world.OwnExercise.Id, "build");
            await using var factory = new OrgAdminProbeFactory(_fixture.ConnectionString!);
            using var client = OrgAdminTestWorld.CreateClient(factory, world.Token);

            using var response = await DeleteAsync(client, world.OwnExercise.Id, world.OwnExercise.Name);

            response.StatusCode.Should().Be(HttpStatusCode.Forbidden, "{0}", role);
            (await ExistsAsync(world.OwnExercise.Id)).Should().BeTrue();
        }
    }

    [RequiresDockerFact]
    public async Task Delete_RemovesTheFiles_RetriesAfterAnOutage_AndComesBackForALateUpload()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        await SetStateAsync(world.OwnExercise.Id, "build");
        var id = world.OwnExercise.Id;
        await SeedContentAsync(id, world.OwnOrganizationId);
        var revoker = new RecordingConnectionRevoker();
        var open = Guid.NewGuid();
        await using (var write = _fixture.CreateContext())
        {
            write.Sessions.Add(new Session
            {
                Id = open,
                ExerciseId = id,
                TokenHash = Guid.NewGuid().ToString("N"),
                ActingHumanId = world.CallerStaffUserId.ToString(),
                PrincipalId = world.CallerStaffUserId.ToString(),
                StaffUserId = world.CallerStaffUserId,
                Kind = "staff",
                Role = "controller",
                IssuedAt = DateTimeOffset.UtcNow,
                ExpiresAt = DateTimeOffset.UtcNow.AddHours(1),
            });
            await write.SaveChangesAsync();
        }

        var store = new InMemoryMediaStore { EraseFault = new IOException("storage is down") };
        string Name(Guid exerciseId) => MediaBlobNames.Build(exerciseId, Guid.NewGuid(), "png");
        store.Blobs[Name(id)] = ("image/png", [1]);
        var others = Name(world.OtherExercise.Id);
        store.Blobs[others] = ("image/png", [1]);
        await using var probe = new OrgAdminProbeFactory(_fixture.ConnectionString!);
        await using var factory = probe.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.AddSingleton<IMediaStore>(store);
            services.AddSingleton<ISessionConnectionRevoker>(revoker);
            // Run by hand below, so the test and the hosted service never race.
            services.RemoveAll<IHostedService>();
        }));
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", world.Token);
        var cleaner = factory.Services.GetRequiredService<DeletedExerciseCleaner>();

        using var response = await DeleteAsync(client, id, world.OwnExercise.Name);
        response.StatusCode.Should().Be(HttpStatusCode.NoContent);

        revoker.Revoked.Should().Equal([open], "a page still open on it is disconnected");

        // Setting up the AI engine leaves a loop and a clock running in build.
        var loops = factory.Services.GetRequiredService<IReactionLoopRegistry>();
        loops.Register(new ReactionLoopRegistration
        {
            ExerciseId = id,
            ExerciseBrief = "A flood.",
            TimeZone = "UTC",
            TimeZoneInfo = TimeZoneInfo.Utc,
            ScenarioStart = DateTimeOffset.UtcNow,
            Autonomy = EngineAutonomyState.Create(id, AutonomyLevel.Suggest),
            ControllerDeskId = Guid.NewGuid(),
            PersonasByHandle = new Dictionary<string, EnginePersona>(),
            Storylines = [],
        });
        await cleaner.RunDueAsync();
        loops.Active.Should().NotContain(loop => loop.ExerciseId == id);
        var owed = await OwedAsync(id);
        owed!.CleanedAt.Should().BeNull("storage was down");
        owed.NextRunAt.Should().BeAfter(DateTimeOffset.UtcNow);
        store.Blobs.Should().HaveCount(2);

        // A server that has lost its storage settings must not write the job off either.
        await MakeDueAsync(id);
        await using (var unconfigured = probe.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.AddSingleton<IMediaStore, UnconfiguredMediaStore>();
            services.RemoveAll<IHostedService>();
        })))
        {
            await unconfigured.Services.GetRequiredService<DeletedExerciseCleaner>().RunDueAsync();
            (await OwedAsync(id))!.CleanedAt.Should().BeNull("the files are still in storage");
        }

        store.EraseFault = null;
        await MakeDueAsync(id);
        await cleaner.RunDueAsync();
        owed = await OwedAsync(id);
        owed!.CleanedAt.Should().NotBeNull();
        owed.NextRunAt.Should().Be(owed.CleanedAt!.Value + DeletedExerciseCleaner.SettleTime);
        store.Blobs.Keys.Should().Equal(others);

        // An upload that was streaming during the delete lands afterwards, file and row.
        store.Blobs[Name(id)] = ("image/png", [1]);
        await using (var write = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = id }))
        {
            write.MediaAssets.Add(new MediaAsset
            {
                Id = Guid.NewGuid(),
                ExerciseId = id,
                Kind = "image",
                ContentType = "image/png",
                BlobName = Name(id),
                OriginalFileName = "late.png",
                UploadedByHumanId = "late",
                CreatedScenarioTime = DateTimeOffset.UtcNow,
                CreatedWallClock = DateTimeOffset.UtcNow,
            });
            await write.SaveChangesAsync();
        }

        await MakeDueAsync(id);
        await cleaner.RunDueAsync();
        store.Blobs.Keys.Should().Equal(others);
        (await CountRowsAsync(id)).Should().Be(0);
        (await OwedAsync(id)).Should().BeNull("nothing is owed any more");
    }

    private async Task<DeletedExercise?> OwedAsync(Guid exerciseId)
    {
        await using var read = _fixture.CreateContext();
        return await read.DeletedExercises.AsNoTracking().SingleOrDefaultAsync(row => row.Id == exerciseId);
    }

    private async Task MakeDueAsync(Guid exerciseId)
    {
        await using var write = _fixture.CreateContext();
        await write.DeletedExercises.Where(row => row.Id == exerciseId)
            .ExecuteUpdateAsync(set => set.SetProperty(row => row.NextRunAt, DateTimeOffset.UtcNow.AddMinutes(-1)));
    }

    private static Task<HttpResponseMessage> DeleteAsync(HttpClient client, Guid exerciseId, string? confirmName) =>
        client.PostAsJsonAsync(new Uri($"/api/org/exercises/{exerciseId}/delete", UriKind.Relative), new { confirmName });

    private async Task SetStateAsync(Guid exerciseId, string status, DateTimeOffset? firstLiveAt = null)
    {
        await using var write = _fixture.CreateContext();
        await write.Exercises.Where(e => e.Id == exerciseId)
            .ExecuteUpdateAsync(set => set.SetProperty(e => e.Status, status).SetProperty(e => e.FirstLiveAt, firstLiveAt));
    }

    private async Task<bool> ExistsAsync(Guid exerciseId)
    {
        await using var read = _fixture.CreateContext();
        return await read.Exercises.AnyAsync(e => e.Id == exerciseId);
    }

    /// <summary>Rows that point at each other: a participant with a session and a reset link, a picture, a post and its reply,
    /// and an evaluator's notes (one on a moment, one on the post).</summary>
    private async Task SeedContentAsync(Guid exerciseId, Guid organizationId)
    {
        await using var write = _fixture.CreateContext(new Pulse.WebApi.Data.ExerciseContext { CurrentExerciseId = exerciseId });
        var now = DateTimeOffset.UtcNow;
        var persona = new Persona { Id = Guid.NewGuid(), ExerciseId = exerciseId, DisplayName = "Rosa", Handle = "@rosa", Kind = "participant" };
        var enrollment = new Enrollment { Id = Guid.NewGuid(), ExerciseId = exerciseId, Role = "participant", PersonaId = persona.Id, CreatedAt = now };
        var account = new Account
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            Username = "rosa",
            DisplayName = "Rosa",
            EnrollmentId = enrollment.Id,
            CitizenPersonaId = persona.Id,
            CreatedAt = now,
        };
        write.AddRange(persona, enrollment, account);
        await write.SaveChangesAsync();

        MediaAsset NewAsset(Guid? poster) => new()
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            Kind = "image",
            ContentType = "image/png",
            BlobName = $"{Guid.NewGuid():N}.png",
            OriginalFileName = "a.png",
            UploadedByHumanId = "rosa",
            UploadedByAccountId = account.Id,
            CreatedScenarioTime = now,
            CreatedWallClock = now,
            PosterMediaAssetId = poster,
        };
        var poster = NewAsset(null);
        var asset = NewAsset(poster.Id);
        write.Add(poster);
        await write.SaveChangesAsync();
        write.Add(asset);
        persona.AvatarMediaId = poster.Id;

        Post NewPost(Guid? parent) => new()
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            AuthorPersonaId = persona.Id,
            Body = "Hello",
            CreatedScenarioTime = now,
            Origin = "participant",
            ActingHumanId = "rosa",
            CreatedWallClock = now,
            ParentPostId = parent,
        };
        var post = NewPost(null);
        write.Add(post);
        await write.SaveChangesAsync();
        write.Add(NewPost(post.Id));
        write.Add(new PostMediaItem { Id = Guid.NewGuid(), ExerciseId = exerciseId, PostId = post.Id, MediaAssetId = asset.Id, Alt = "A" });

        // An evaluator can write notes while the exercise is in build; their foreign key to the exercise is Restrict.
        EvaluatorNote NewNote(string anchorKind, Guid? anchorPostId) => new()
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            AuthorStaffUserId = Guid.NewGuid(),
            Category = EvaluatorNote.DefaultCategory,
            Body = "Checked the feed.",
            AnchorKind = anchorKind,
            AnchorPostId = anchorPostId,
            AnchorScenarioTime = now,
            CreatedScenarioTime = now,
            CreatedWallClock = now,
        };
        write.Add(NewNote(EvaluatorNotePolicy.AnchorMoment, null));
        write.Add(NewNote(EvaluatorNotePolicy.AnchorPost, post.Id));
        write.Add(new CredentialToken
        {
            Id = Guid.NewGuid(),
            TokenHash = Guid.NewGuid().ToString("N"),
            Purpose = "reset",
            AccountId = account.Id,
            OrganizationId = organizationId,
            ExpiresAt = now.AddHours(1),
            CreatedAt = now,
        });
        await write.SaveChangesAsync();
    }

    /// <summary>Every row, in every table, that names the exercise (the organization's audit trail aside).</summary>
    private async Task<int> CountRowsAsync(Guid exerciseId)
    {
        await using var read = _fixture.CreateContext();
        var total = 0;
        foreach (var type in ExerciseRowSet.InDeleteOrder(read.Model))
        {
            var count = typeof(ExerciseDeleteEndpointTests)
                .GetMethod(nameof(CountAsync), System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static)!
                .MakeGenericMethod(type.ClrType);
            total += await (Task<int>)count.Invoke(null, [read, exerciseId])!;
        }

        return total;
    }

    private static Task<int> CountAsync<TEntity>(PulseDbContext context, Guid exerciseId)
        where TEntity : class =>
        context.Set<TEntity>().IgnoreQueryFilters()
            .CountAsync(row => EF.Property<Guid?>(row, ExerciseRowSet.ExerciseIdProperty) == exerciseId);
}

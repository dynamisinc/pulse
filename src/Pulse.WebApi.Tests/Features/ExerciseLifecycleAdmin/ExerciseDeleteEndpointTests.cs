namespace Pulse.WebApi.Tests.Features.ExerciseLifecycleAdmin;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Tests.Data;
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

    /// <summary>Rows that point at each other: a participant with a session and a reset link, a picture, a post and its reply.</summary>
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

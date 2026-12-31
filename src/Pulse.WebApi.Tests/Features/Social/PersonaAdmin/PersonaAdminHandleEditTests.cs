namespace Pulse.WebApi.Tests.Features.Social.PersonaAdmin;

using System;
using System.Net;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Injects;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Helpers;
using Xunit;
using static Pulse.WebApi.Tests.Features.Social.PersonaAdmin.PersonaAdminHttp;

/// <summary>
/// The persona PATCH's <c>handle</c> field (persona-management 03, decision 4): a staff-created persona's handle may be
/// corrected until the persona is first used, and never otherwise. Covers the 200 + re-derived magnitude, the 409 for a
/// used persona and for a seeded one, the case-insensitive uniqueness (its own handle in another case allowed), and the
/// unique-index race. Real <c>Program</c> pipeline, real tokens, real SQL.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PersonaAdminHandleEditTests
{
    private readonly PersonaAdminSeeder _seed;

    public PersonaAdminHandleEditTests(MsSqlContainerFixture fixture) => _seed = new PersonaAdminSeeder(fixture);

    [RequiresDockerFact]
    public async Task UnusedStaffCreatedPersona_HandleEdit_Returns200_AndReDerivesTheMagnitude()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "KestrelWatr", createdByStaffUserId: Guid.NewGuid());
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await PatchAsync(client, personaId, new { handle = "@KestrelWater" });

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await ReadObjectAsync(response);
        body.GetProperty("handle").GetString().Should().Be("KestrelWater");
        body.GetProperty("createdByStaff").GetBoolean().Should().BeTrue();

        var row = await _seed.ReadPersonaAsync(personaId);
        row.Handle.Should().Be("KestrelWater");
        row.AudienceMagnitude.Should().Be(
            PersonaCastSeeder.DeriveAudienceMagnitude("large", "KestrelWater"), "the magnitude is re-derived from the band and the new handle");
    }

    [RequiresDockerFact]
    public async Task UnusedStaffCreatedPersona_MayChangeOnlyTheCaseOfItsOwnHandle()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "kestrelwater", createdByStaffUserId: Guid.NewGuid());
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await PatchAsync(client, personaId, new { handle = "KestrelWater" });

        response.StatusCode.Should().Be(HttpStatusCode.OK, "its own handle in another case is not a collision");
        (await _seed.ReadPersonaAsync(personaId)).Handle.Should().Be("KestrelWater");
    }

    /// <summary>Every reference kind that makes a persona "used" (persona-management 03, decision 4).</summary>
    public static TheoryData<string> ReferenceKinds => new()
    {
        "post-author",
        "inject-item-post",
        "noise-post",
        "post-reaction",
        "follow-follower",
        "follow-followee",
        "content-item-byline-soft-deleted",
        "outlet-pairing-soft-deleted",
        "active-enrollment",
        "session",
        "imitated-by-lookalike",
    };

    [RequiresDockerTheory]
    [MemberData(nameof(ReferenceKinds))]
    public async Task UsedStaffCreatedPersona_HandleEdit_Returns409_AndChangesNothing(string referenceKind)
    {
        var exercise = await _seed.SeedExerciseAsync();
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: $"U{Guid.NewGuid():N}"[..20], createdByStaffUserId: Guid.NewGuid());
        await SeedReferenceAsync(exercise.Id, personaId, referenceKind);
        var before = await _seed.ReadPersonaAsync(personaId);
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await PatchAsync(client, personaId, new { displayName = "Should not apply", handle = "KestrelWater" });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict, $"a {referenceKind} reference means the persona has been used");
        (await ReadMessageAsync(response)).Should().Be(PersonaAdminMessages.HandleLocked);
        var after = await _seed.ReadPersonaAsync(personaId);
        after.Handle.Should().Be(before.Handle);
        after.DisplayName.Should().Be(before.DisplayName, "the whole patch is refused, nothing half-applied");
        after.AudienceMagnitude.Should().Be(before.AudienceMagnitude);
    }

    [RequiresDockerFact]
    public async Task RevokedOnlyEnrollment_CannotNameAPersona_TheSchemaForbidsIt()
    {
        // The "revoked-only enrollment → still editable" case is unrepresentable: a persona belongs only to a
        // participant / pio enrollment (CK_Enrollments_PersonaId_ParticipantRolesOnly), and only a STAFF enrollment can be
        // revoked (CK_Enrollments_DeletedAt_StaffOnly). So the .Active() on the used-check's enrollment probe can never
        // hide a persona-naming row; this pins that, so a schema change that makes the case reachable fails here first.
        var exercise = await _seed.SeedExerciseAsync();
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, createdByStaffUserId: Guid.NewGuid());

        await using var context = _seed.CreateContext();
        context.Enrollments.Add(new Enrollment
        {
            Id = Guid.NewGuid(),
            ExerciseId = exercise.Id,
            Role = "participant",
            PersonaId = personaId,
            CreatedAt = DateTimeOffset.UtcNow,
            DeletedAt = DateTimeOffset.UtcNow,
        });

        var act = () => context.SaveChangesAsync();

        var thrown = await act.Should().ThrowAsync<DbUpdateException>("a revoked enrollment naming a persona cannot exist");
        thrown.Which.InnerException!.Message.Should().Contain(
            "CK_Enrollments_DeletedAt_StaffOnly", "the pin must fail for the constraint it names, not an unrelated reason");
    }

    /// <summary>#1122: a wrong type or audience size can be put right on any persona nobody has used yet.</summary>
    [RequiresDockerFact]
    public async Task UnusedPersona_TypeAndAudience_CanChange_AndDeriveKindAndMagnitude()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "WrongType");
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        (await ReadObjectAsync(await client.GetAsync(new Uri($"/api/staff/personas/{personaId}/used", UriKind.Relative))))
            .GetProperty("used").GetBoolean().Should().BeFalse();
        var response = await PatchAsync(client, personaId, new { personaType = "influencer", audienceBand = "micro" });

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var row = await _seed.ReadPersonaAsync(personaId);
        row.PersonaType.Should().Be("influencer");
        row.Kind.Should().Be("human", "the kind follows the type");
        row.AudienceBand.Should().Be("micro");
        row.AudienceMagnitude.Should().Be(PersonaCastSeeder.DeriveAudienceMagnitude("micro", "WrongType"));
    }

    [RequiresDockerFact]
    public async Task UsedPersona_TypeAndAudience_Return409_ButResendingThemIsNoChange()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "UsedType");
        await _seed.SeedPostAsync(exercise.Id, personaId);
        var before = await _seed.ReadPersonaAsync(personaId);
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        (await ReadObjectAsync(await client.GetAsync(new Uri($"/api/staff/personas/{personaId}/used", UriKind.Relative))))
            .GetProperty("used").GetBoolean().Should().BeTrue();
        foreach (var change in new object[] { new { personaType = "influencer" }, new { audienceBand = "nano" } })
        {
            var refused = await PatchAsync(client, personaId, change);
            refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
            (await ReadMessageAsync(refused)).Should().Be(PersonaAdminMessages.TypeLocked);
        }

        var same = await PatchAsync(client, personaId, new { personaType = before.PersonaType, audienceBand = before.AudienceBand });
        same.StatusCode.Should().Be(HttpStatusCode.OK);
        (await _seed.ReadPersonaAsync(personaId)).AudienceMagnitude.Should().Be(before.AudienceMagnitude);
    }

    [RequiresDockerFact]
    public async Task Used_ForAnotherExercisesPersona_Is404()
    {
        var mine = await _seed.SeedExerciseAsync();
        var other = await _seed.SeedExerciseAsync();
        var foreign = await _seed.SeedPersonaAsync(other.Id);
        var controller = await _seed.SeedControllerSessionAsync(mine.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(mine.Host, controller);

        (await client.GetAsync(new Uri($"/api/staff/personas/{foreign}/used", UriKind.Relative)))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    private async Task SeedReferenceAsync(Guid exerciseId, Guid personaId, string referenceKind)
    {
        var scenario = new DateTimeOffset(2033, 9, 4, 13, 0, 0, TimeSpan.Zero);
        var other = await _seed.SeedPersonaAsync(exerciseId);
        await using var seed = _seed.CreateContext();

        switch (referenceKind)
        {
            case "post-author":
                await _seed.SeedPostAsync(exerciseId, personaId);
                return;
            case "inject-item-post":
                var inject = ChannelRows.Inject(exerciseId);
                seed.InjectItems.Add(inject);
                seed.InjectItemPosts.Add(new InjectItemPost
                {
                    Id = Guid.NewGuid(),
                    ExerciseId = exerciseId,
                    InjectItemId = inject.Id,
                    Sequence = 1,
                    PersonaId = personaId,
                    Text = "Boil water notice.",
                    Status = InjectPostStatuses.Pending,
                });
                break;
            case "noise-post":
                seed.NoisePosts.Add(new NoisePost
                {
                    Id = Guid.NewGuid(),
                    ExerciseId = exerciseId,
                    PersonaId = personaId,
                    Text = "Anyone else lose power?",
                    CreatedWallClock = DateTimeOffset.UtcNow,
                });
                break;
            case "post-reaction":
                var postId = await _seed.SeedPostAsync(exerciseId, other);
                seed.PostReactions.Add(new PostReaction
                {
                    Id = Guid.NewGuid(),
                    ExerciseId = exerciseId,
                    PostId = postId,
                    PersonaId = personaId,
                    Kind = ReactionKinds.Like,
                    CreatedScenarioTime = scenario,
                });
                break;
            case "follow-follower":
            case "follow-followee":
                var follower = referenceKind == "follow-follower";
                seed.Follows.Add(new Follow
                {
                    Id = Guid.NewGuid(),
                    ExerciseId = exerciseId,
                    FollowerPersonaId = follower ? personaId : other,
                    FolloweePersonaId = follower ? other : personaId,
                    CreatedScenarioTime = scenario,
                    CreatedWallClock = DateTimeOffset.UtcNow,
                });
                break;
            case "content-item-byline-soft-deleted":
                var outlet = ChannelRows.Outlet(exerciseId, slug: $"o-{Guid.NewGuid():N}"[..20]);
                var item = ChannelRows.ContentItem(exerciseId, outlet.Id, slug: $"c-{Guid.NewGuid():N}"[..20]);
                item.BylinePersonaId = personaId;
                item.DeletedAt = DateTimeOffset.UtcNow;
                seed.Outlets.Add(outlet);
                seed.ContentItems.Add(item);
                break;
            case "outlet-pairing-soft-deleted":
                var paired = ChannelRows.Outlet(exerciseId, slug: $"p-{Guid.NewGuid():N}"[..20]);
                paired.PairedPersonaId = personaId;
                paired.DeletedAt = DateTimeOffset.UtcNow;
                seed.Outlets.Add(paired);
                break;
            case "active-enrollment":
                seed.Enrollments.Add(new Enrollment
                {
                    Id = Guid.NewGuid(),
                    ExerciseId = exerciseId,
                    Role = "participant",
                    PersonaId = personaId,
                    CreatedAt = DateTimeOffset.UtcNow,
                });
                break;
            case "session":
                seed.Sessions.Add(TestSessions.NewSession($"used-{Guid.NewGuid():N}", exerciseId, personaId));
                break;
            case "imitated-by-lookalike":
                await _seed.SeedPersonaAsync(exerciseId, verified: false, imitatesPersonaId: personaId);
                return;
            default:
                throw new ArgumentOutOfRangeException(nameof(referenceKind), referenceKind, "Unknown reference kind.");
        }

        await seed.SaveChangesAsync();
    }

    [RequiresDockerFact]
    public async Task SeededPersona_HandleEdit_Returns409_EvenWhenUnused()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "SeededAgency");
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await PatchAsync(client, personaId, new { handle = "SeededAgency2" });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await ReadMessageAsync(response)).Should().Be(PersonaAdminMessages.HandleLocked);
        (await _seed.ReadPersonaAsync(personaId)).Handle.Should().Be("SeededAgency");
    }

    [RequiresDockerFact]
    public async Task SeededPersona_ResendingItsExactHandle_IsNotAChange()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "SeededAgency");
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await PatchAsync(client, personaId, new { displayName = "Renamed", handle = "@SeededAgency" });

        response.StatusCode.Should().Be(HttpStatusCode.OK, "the stored handle does not change, so nothing is refused");
        (await _seed.ReadPersonaAsync(personaId)).DisplayName.Should().Be("Renamed");
    }

    [RequiresDockerFact]
    public async Task HandleTakenByAnotherPersona_InAnotherCase_Returns409_WithTheContractText()
    {
        var exercise = await _seed.SeedExerciseAsync();
        await _seed.SeedPersonaAsync(exercise.Id, handle: "KestrelWater");
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "KestrelWatr", createdByStaffUserId: Guid.NewGuid());
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await PatchAsync(client, personaId, new { handle = "kestrelwater" });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await ReadMessageAsync(response)).Should().Be("@kestrelwater is already used in this exercise.");
        (await _seed.ReadPersonaAsync(personaId)).Handle.Should().Be("KestrelWatr");
    }

    [RequiresDockerFact]
    public async Task HandleUsedInAnotherExercise_IsFree()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var other = await _seed.SeedExerciseAsync();
        await _seed.SeedPersonaAsync(other.Id, handle: "KestrelWater");
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "KestrelWatr", createdByStaffUserId: Guid.NewGuid());
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);

        await using var factory = _seed.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, controller);

        var response = await PatchAsync(client, personaId, new { handle = "KestrelWater" });

        response.StatusCode.Should().Be(HttpStatusCode.OK, "handles are unique per exercise (COR-001)");
    }

    [RequiresDockerFact]
    public async Task UniqueIndexRace_OnAHandleEdit_Returns409_NeverA500()
    {
        var exercise = await _seed.SeedExerciseAsync();
        var personaId = await _seed.SeedPersonaAsync(exercise.Id, handle: "BeforeRace", createdByStaffUserId: Guid.NewGuid());
        var controller = await _seed.SeedControllerSessionAsync(exercise.Id);
        var racer = new ConcurrentPersonaHandleWriter(_seed.ConnectionString, "Raced_Edit");

        await using var baseFactory = _seed.CreateFactory();
        await using var factory = baseFactory.WithWebHostBuilder(builder => builder.ConfigureTestServices(
            services => services.ConfigureDbContext<PulseDbContext>(options => options.AddInterceptors(racer))));
        using var client = factory.CreateClient(new() { BaseAddress = new Uri($"http://{exercise.Host}") });
        client.DefaultRequestHeaders.Authorization = new("Bearer", controller);

        var response = await PatchAsync(client, personaId, new { handle = "raced_edit" });

        racer.Fired.Should().BeTrue();
        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await ReadMessageAsync(response)).Should().Be("@raced_edit is already used in this exercise.");
        (await _seed.ReadPersonaAsync(personaId)).Handle.Should().Be("BeforeRace");
    }
}

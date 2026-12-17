namespace Pulse.WebApi.Tests.Features.Social.AvatarLibrary;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Social.AvatarLibrary;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Social.PersonaLibrary;
using static Pulse.WebApi.Tests.Features.Social.AvatarLibrary.AvatarLibraryTestSupport;

/// <summary>
/// persona-management 05 (#57): the bundled library routes over the real host and database. The list and the image are
/// staff-only reads of bundled content; <c>copy</c> puts a library image into the CURRENT exercise's media only (an
/// ordinary exercise <see cref="MediaAsset"/>), for a planner or controller of that exercise, and never for a participant,
/// an evaluator or a read-only session.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class AvatarLibraryEndpointTests
{
    private readonly MsSqlContainerFixture _fixture;

    public AvatarLibraryEndpointTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task List_ServesTheLibraryToStaffOfTheOrganization_ExerciseBoundOrOrgScope_AndRefusesEveryoneElse()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);

        foreach (var token in new[] { await world.ExerciseStaffTokenAsync(EnrollmentRoles.Planner), await world.OrgAdminTokenAsync() })
        {
            using var client = factory.ClientFor(world.Host, token);
            using var response = await client.GetAsync(new Uri(AvatarLibraryEndpoints.ListRoute, UriKind.Relative));
            response.StatusCode.Should().Be(HttpStatusCode.OK);

            var items = (await ReadJsonAsync(response)).EnumerateArray().ToList();
            items.Select(item => item.GetProperty("id").GetString()).Should().Equal(
                [AvatarLibraryWebApplicationFactory.AgencyId, AvatarLibraryWebApplicationFactory.CitizenId], "ordered by type");
            var citizen = items[1];
            citizen.GetProperty("personaType").GetString().Should().Be("citizen");
            citizen.GetProperty("kind").GetString().Should().Be(AvatarLibraryCatalog.PortraitKind);
            citizen.GetProperty("label").GetString().Should().Be("Test Portrait");
            citizen.GetProperty("url").GetString().Should().Be("/api/staff/avatar-library/citizen/test-portrait");
            items[0].GetProperty("kind").GetString().Should().Be(AvatarLibraryCatalog.MarkKind);
        }

        foreach (var token in new[] { await ParticipantTokenAsync(_fixture, world.ExerciseId), null })
        {
            using var client = factory.ClientFor(world.Host, token);
            using var response = await client.GetAsync(new Uri(AvatarLibraryEndpoints.ListRoute, UriKind.Relative));
            response.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "the library is staff-only");
        }
    }

    [RequiresDockerFact]
    public async Task Image_ServesTheSniffedBytesWithNosniff_AndAnUnknownIdIsTheBare404()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        using var client = factory.ClientFor(world.Host, await world.ExerciseStaffTokenAsync(EnrollmentRoles.Evaluator));

        using var image = await client.GetAsync(new Uri(AvatarLibraryEndpoints.UrlFor(AvatarLibraryWebApplicationFactory.AgencyId), UriKind.Relative));
        image.StatusCode.Should().Be(HttpStatusCode.OK);
        image.Content.Headers.ContentType!.MediaType.Should().Be("image/jpeg");
        image.Headers.GetValues("X-Content-Type-Options").Should().ContainSingle().Which.Should().Be("nosniff");
        image.Headers.CacheControl!.Private.Should().BeTrue();
        (await image.Content.ReadAsByteArrayAsync()).Should().Equal(AvatarLibraryWebApplicationFactory.MarkBytes);

        using var unknown = await client.GetAsync(new Uri("/api/staff/avatar-library/citizen/no-such-image", UriKind.Relative));
        unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);

        using var anonymous = factory.ClientFor(world.Host, null);
        using var refused = await anonymous.GetAsync(new Uri(AvatarLibraryEndpoints.UrlFor(AvatarLibraryWebApplicationFactory.AgencyId), UriKind.Relative));
        refused.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [RequiresDockerFact]
    public async Task Copy_CreatesAnExerciseMediaAsset_InTheCurrentExerciseOnly_ForAPlannerOrAController()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        var otherExercise = await world.SeedExerciseAsync();
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);

        foreach (var role in new[] { EnrollmentRoles.Planner, EnrollmentRoles.Controller })
        {
            using var client = factory.ClientFor(world.Host, await world.ExerciseStaffTokenAsync(role));
            using var response = await client.PostAsync(new Uri("/api/staff/avatar-library/citizen/test-portrait/copy", UriKind.Relative), null);
            response.StatusCode.Should().Be(HttpStatusCode.Created, "a {0} may copy a library image into the exercise", role);

            var view = await ReadJsonAsync(response);
            var mediaId = Guid.Parse(view.GetProperty("id").GetString()!);
            view.GetProperty("kind").GetString().Should().Be(MediaKinds.Image);

            var asset = (await ExerciseMediaAsync(_fixture, world.ExerciseId)).Single(row => row.Id == mediaId);
            asset.ContentType.Should().Be("image/png");
            asset.BlobName.Should().StartWith($"{world.ExerciseId:D}/", "the copy is stored under the CURRENT exercise's prefix");
            factory.Store.Blobs[asset.BlobName].Bytes.Should().Equal(AvatarLibraryWebApplicationFactory.PortraitBytes);
        }

        (await ExerciseMediaAsync(_fixture, otherExercise)).Should().BeEmpty("a copy never lands in another exercise");

        // Fail closed: the other exercise's scope cannot see the copies at all.
        await using var otherScope = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = otherExercise });
        (await otherScope.MediaAssets.CountAsync()).Should().Be(0);
    }

    [RequiresDockerFact]
    public async Task Copy_IsRefusedForParticipantsEvaluatorsReadOnlySessionsAndAnonymous_AndAnUnknownIdIs404()
    {
        var world = await PersonaLibraryWorld.SeedAsync(_fixture);
        using var factory = new AvatarLibraryWebApplicationFactory(_fixture.ConnectionString!);
        var copy = new Uri("/api/staff/avatar-library/citizen/test-portrait/copy", UriKind.Relative);

        foreach (var (token, expected) in new (string?, HttpStatusCode)[]
        {
            (await ParticipantTokenAsync(_fixture, world.ExerciseId), HttpStatusCode.Unauthorized),
            (null, HttpStatusCode.Unauthorized),
            (await world.ExerciseStaffTokenAsync(EnrollmentRoles.Evaluator), HttpStatusCode.Forbidden),
            (await ReadOnlyControllerTokenAsync(_fixture, world), HttpStatusCode.Forbidden),
            (await world.OrgAdminTokenAsync(), HttpStatusCode.Unauthorized),
        })
        {
            using var client = factory.ClientFor(world.Host, token);
            using var response = await client.PostAsync(copy, null);
            response.StatusCode.Should().Be(expected);
        }

        (await ExerciseMediaAsync(_fixture, world.ExerciseId)).Should().BeEmpty("a refused copy writes nothing");

        using var planner = factory.ClientFor(world.Host, await world.ExerciseStaffTokenAsync(EnrollmentRoles.Planner));
        using var unknown = await planner.PostAsync(new Uri("/api/staff/avatar-library/citizen/nope/copy", UriKind.Relative), null);
        unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }
}

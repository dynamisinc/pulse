namespace Pulse.WebApi.Tests.Features.ExerciseConfiguration.SignInMethods;

using System;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseConfiguration.SignInMethods;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Features.Identity.Credentials;
using Pulse.WebApi.Tests.Features.Identity.DayWord;
using Pulse.WebApi.Tests.Features.Identity.PersonalLinks;
using Xunit;

/// <summary>
/// identity-auth-roles/22 (#577) over the real host: each participant sign-in route admits only while the exercise allows its
/// method, a switched-off method answers byte for byte like a wrong credential, and the pre-auth read tells the sign-in page
/// about the host's own exercise only.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class SignInMethodsEnforcementTests
{
    private const string Word = "Maple Harbor 42";

    private readonly MsSqlContainerFixture _fixture;
    private readonly ParticipantCredentialTestWorld _participants;
    private readonly CredentialTestWorld _staff;

    public SignInMethodsEnforcementTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _participants = new ParticipantCredentialTestWorld(fixture);
        _staff = new CredentialTestWorld(fixture);
    }

    [RequiresDockerTheory]
    [InlineData(ExerciseSignInMethods.All)]
    [InlineData(ExerciseSignInMethods.PersonalLink)]
    [InlineData(ExerciseSignInMethods.DayWord)]
    [InlineData(ExerciseSignInMethods.Password)]
    [InlineData(ExerciseSignInMethods.None)]
    public async Task EachRoute_AdmitsOnlyItsOwnMethod_AndRefusesExactlyLikeAWrongCredential(ExerciseSignInMethods allowed)
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (exercise, host) = await _participants.SeedExerciseAsync(org, allowed);
        var seeded = await _participants.SeedAccountAsync(exercise);
        var (_, token) = await PersonalLinkSeed.LinkAsync(_fixture, await _participants.ReadAccountAsync(seeded.Id));
        await DayWordTestSupport.SeedWordAsync(
            _fixture, exercise, ExerciseDay.Today("America/Chicago", DateTimeOffset.UtcNow, rolloverHour: 0), Word);

        await using var factory = ParticipantCredentialTestWorld.MailingFactory(_fixture.ConnectionString!, new RecordingPulseMailer());
        using var client = ParticipantCredentialTestWorld.HostClient(factory, host);

        (ExerciseSignInMethods Method, string Route, object Right, object Wrong)[] cases =
        [
            (ExerciseSignInMethods.PersonalLink, "/api/auth/join", new { token }, new { token = ParticipantLinkTokens.Generate() }),
            (ExerciseSignInMethods.DayWord, "/api/auth/word",
                new { signInName = seeded.Username, word = Word }, new { signInName = seeded.Username, word = "Maple Harbor 43" }),
            (ExerciseSignInMethods.Password, "/api/auth/login",
                new { username = seeded.Username, password = ParticipantCredentialTestWorld.OldPassword },
                new { username = seeded.Username, password = "not-the-password-11" }),
        ];

        foreach (var (method, route, right, wrong) in cases)
        {
            using var response = await client.PostAsJsonAsync(new Uri(route, UriKind.Relative), right);
            using var refused = await client.PostAsJsonAsync(new Uri(route, UriKind.Relative), wrong);
            refused.StatusCode.Should().Be(HttpStatusCode.Unauthorized);

            if (allowed.HasFlag(method))
            {
                response.StatusCode.Should().Be(HttpStatusCode.OK, "{0} is allowed", method);
                continue;
            }

            response.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "{0} is switched off", method);
            (await response.Content.ReadAsStringAsync()).Should().Be(
                await refused.Content.ReadAsStringAsync(), "a switched-off {0} reveals nothing", method);
        }
    }

    [RequiresDockerFact]
    public async Task TheSignInPageRead_NeedsNoSession_ReportsTheHostsExerciseOnly_AndIsABare404ForAnUnknownHost()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (otherOrg, _) = await _staff.SeedOrganizationAsync();
        var (_, hostA) = await _participants.SeedExerciseAsync(org, ExerciseSignInMethods.DayWord);
        var (_, hostB) = await _participants.SeedExerciseAsync(otherOrg, ExerciseSignInMethods.PersonalLink | ExerciseSignInMethods.Password);

        await using var factory = ParticipantCredentialTestWorld.MailingFactory(_fixture.ConnectionString!, new RecordingPulseMailer());

        (await ReadAsync(factory, hostA)).Should().Be("""{"personalLink":false,"dayWord":true,"password":false}""");
        (await ReadAsync(factory, hostB)).Should().Be("""{"personalLink":true,"dayWord":false,"password":true}""");

        using var unknown = ParticipantCredentialTestWorld.HostClient(factory, $"unknown-{Guid.NewGuid():N}.example.com");
        using var missing = await unknown.GetAsync(new Uri("/api/auth/participant/methods", UriKind.Relative));
        missing.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await missing.Content.ReadAsStringAsync()).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task APlannerOfAnotherCustomer_AtThisExercisesAddress_ReadsAndChangesOnlyTheirOwn()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (otherOrg, _) = await _staff.SeedOrganizationAsync();
        var (exercise, host) = await _participants.SeedExerciseAsync(org);
        var (elsewhere, _) = await _participants.SeedExerciseAsync(otherOrg);
        var (person, _) = await _staff.SeedPersonAsync(otherOrg);
        await _staff.SeedEnrollmentAsync(elsewhere, person, "planner");
        var (_, token, _) = await _staff.SeedStaffSessionAsync(person, elsewhere, "planner");

        await using var factory = ParticipantCredentialTestWorld.MailingFactory(_fixture.ConnectionString!, new RecordingPulseMailer());
        using var client = ParticipantCredentialTestWorld.HostClient(factory, host, token);
        using var response = await client.PutAsJsonAsync(
            new Uri(SignInMethodsEndpoints.StaffRoute, UriKind.Relative), new { exerciseId = exercise, password = false });

        // A staff session acts on the exercise it is bound to, whatever the address or the body names: their own.
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var state = await client.GetFromJsonAsync<SignInMethodsDto>(new Uri(SignInMethodsEndpoints.StaffRoute, UriKind.Relative));
        state!.ExerciseId.Should().Be(elsewhere.ToString());
        state.Password.Should().BeFalse();
        await using var read = _fixture.CreateContext();
        (await read.Exercises.AsNoTracking().SingleAsync(e => e.Id == exercise)).SignInMethods.Should().Be(ExerciseSignInMethods.All);
    }

    private static async Task<string> ReadAsync(CredentialProbeFactory factory, string host)
    {
        using var client = ParticipantCredentialTestWorld.HostClient(factory, host);
        using var response = await client.GetAsync(new Uri("/api/auth/participant/methods", UriKind.Relative));
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl?.NoStore.Should().BeTrue();
        return await response.Content.ReadAsStringAsync();
    }
}

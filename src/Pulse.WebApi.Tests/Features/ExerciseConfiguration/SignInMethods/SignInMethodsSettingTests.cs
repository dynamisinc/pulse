namespace Pulse.WebApi.Tests.Features.ExerciseConfiguration.SignInMethods;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseConfiguration.SignInMethods;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.PracticeMode;
using Pulse.WebApi.Tests.Features.Identity.PersonalLinks;
using Xunit;

/// <summary>
/// identity-auth-roles/22 (#577): <c>GET</c>/<c>PUT /api/staff/sign-in-methods</c>. The planner-only rule for the write is
/// probed by <c>RoleMatrixTests</c>.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class SignInMethodsSettingTests
{
    private static readonly Uri Route = new(SignInMethodsEndpoints.StaffRoute, UriKind.Relative);

    private readonly MsSqlContainerFixture _fixture;

    public SignInMethodsSettingTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task Get_NeedsAStaffSession_AssignedToTheResolvedExercise()
    {
        var exercise = await PersonalLinkSeed.ExerciseAsync(_fixture);
        var elsewhere = await PersonalLinkSeed.ExerciseAsync(_fixture);

        await using (var anonymous = await StartAsync(exercise.Id, authenticatedStaff: false))
        {
            (await anonymous.Client.GetAsync(Route)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        await using (var unassigned = await StartAsync(exercise.Id, assignedExerciseId: elsewhere.Id))
        {
            (await unassigned.Client.GetAsync(Route)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        await using var unresolved = await StartAsync(exerciseId: null);
        (await unresolved.Client.GetAsync(Route)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [RequiresDockerFact]
    public async Task EveryMethodIsOn_UntilAPlannerChangesOne_WhichIsSavedWithOneEvent()
    {
        var scenario = new DateTimeOffset(2033, 6, 14, 9, 0, 0, TimeSpan.FromHours(-5));
        var exercise = await PersonalLinkSeed.ExerciseAsync(_fixture, scenarioTime: scenario);
        await PersonalLinkSeed.AccountAsync(_fixture, exercise.Id);
        await using var host = await StartAsync(exercise.Id);

        var before = await host.Client.GetFromJsonAsync<SignInMethodsDto>(Route);
        before.Should().BeEquivalentTo(new
        {
            ExerciseId = exercise.Id.ToString(), PersonalLink = true, DayWord = true, Password = true, HasParticipantAccounts = true,
        });

        var response = await PutAsync(host, personalLink: true, dayWord: true, password: false);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await response.Content.ReadFromJsonAsync<SignInMethodsDto>())!.Password.Should().BeFalse();
        (await StoredAsync(exercise.Id)).Should().Be(ExerciseSignInMethods.PersonalLink | ExerciseSignInMethods.DayWord);

        (await PutAsync(host, personalLink: true, dayWord: true, password: false)).StatusCode.Should().Be(HttpStatusCode.OK);

        var recorded = (await PersonalLinkSeed.ReadEventsAsync(_fixture, exercise.Id)).Should().ContainSingle(
            "saving the same choice again records nothing").Subject;
        recorded.EventType.Should().Be(SignInMethodsService.UpdatedEventType);
        recorded.Channel.Should().Be("system");
        recorded.Actor.Role.Should().Be("planner");
        recorded.Actor.ActingHumanId.Should().Be(host.StaffUserId.ToString());
        recorded.ScenarioTime.Should().Be(scenario);
        recorded.Payload.Should().Be("""{"personalLink":true,"dayWord":true,"password":false}""");
    }

    [RequiresDockerFact]
    public async Task TheLastMethod_StaysOn_WhileParticipantsExist_AndMayGoOffWithout()
    {
        var withPeople = await PersonalLinkSeed.ExerciseAsync(_fixture);
        await PersonalLinkSeed.AccountAsync(_fixture, withPeople.Id);
        var empty = await PersonalLinkSeed.ExerciseAsync(_fixture);

        await using (var host = await StartAsync(withPeople.Id))
        {
            var refused = await PutAsync(host, false, false, false);
            refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
            JsonSerializer.Deserialize<string>(await refused.Content.ReadAsStringAsync())
                .Should().Be(SignInMethodsEndpoints.LastMethodMessage);
            (await StoredAsync(withPeople.Id)).Should().Be(ExerciseSignInMethods.All);
            (await PersonalLinkSeed.ReadEventsAsync(_fixture, withPeople.Id)).Should().BeEmpty();
        }

        await using var emptyHost = await StartAsync(empty.Id);
        (await PutAsync(emptyHost, false, false, false)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await StoredAsync(empty.Id)).Should().Be(ExerciseSignInMethods.None, "None is stored, not the column default");
    }

    [RequiresDockerTheory]
    [InlineData("{}")]
    [InlineData("null")]
    [InlineData("""{"personalLink":null}""")]
    public async Task NamingNoMethod_IsA400_AndChangesNothing(string body)
    {
        var exercise = await PersonalLinkSeed.ExerciseAsync(_fixture);
        await using var host = await StartAsync(exercise.Id);

        using var content = new StringContent(body, System.Text.Encoding.UTF8, "application/json");
        (await host.Client.PutAsync(Route, content)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await StoredAsync(exercise.Id)).Should().Be(ExerciseSignInMethods.All);
    }

    /// <summary>A page opened before someone else's change saves only its own, so it cannot undo theirs.</summary>
    [RequiresDockerFact]
    public async Task ASwitchTheRequestLeavesOut_KeepsItsStoredValue_AndStillCountsAsTheLastOne()
    {
        var exercise = await PersonalLinkSeed.ExerciseAsync(_fixture);
        await PersonalLinkSeed.AccountAsync(_fixture, exercise.Id);
        await using var host = await StartAsync(exercise.Id);

        (await host.Client.PutAsJsonAsync(Route, new { password = false })).StatusCode.Should().Be(HttpStatusCode.OK);
        (await host.Client.PutAsJsonAsync(Route, new { dayWord = false })).StatusCode.Should().Be(HttpStatusCode.OK);
        (await StoredAsync(exercise.Id)).Should().Be(ExerciseSignInMethods.PersonalLink);

        (await host.Client.PutAsJsonAsync(Route, new { personalLink = false })).StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await StoredAsync(exercise.Id)).Should().Be(ExerciseSignInMethods.PersonalLink);
    }

    [RequiresDockerFact]
    public async Task AWriteInOneExercise_NeverReachesAnother_EvenWhenTheBodyNamesIt()
    {
        var mine = await PersonalLinkSeed.ExerciseAsync(_fixture);
        var theirs = await PersonalLinkSeed.ExerciseAsync(_fixture);
        await using var host = await StartAsync(mine.Id);

        var response = await host.Client.PutAsJsonAsync(
            Route, new { exerciseId = theirs.Id, id = theirs.Id, personalLink = true, dayWord = false, password = false });

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await StoredAsync(mine.Id)).Should().Be(ExerciseSignInMethods.PersonalLink);
        (await StoredAsync(theirs.Id)).Should().Be(ExerciseSignInMethods.All);
    }

    private static Task<HttpResponseMessage> PutAsync(PracticeModeTestHost host, bool personalLink, bool dayWord, bool password) =>
        host.Client.PutAsJsonAsync(Route, new { personalLink, dayWord, password });

    private async Task<ExerciseSignInMethods> StoredAsync(Guid exerciseId)
    {
        await using var context = _fixture.CreateContext();
        return await context.Exercises.AsNoTracking().Where(e => e.Id == exerciseId).Select(e => e.SignInMethods).SingleAsync();
    }

    private Task<PracticeModeTestHost> StartAsync(
        Guid? exerciseId, bool authenticatedStaff = true, Guid? assignedExerciseId = null) =>
        PracticeModeTestHost.StartAsync(_fixture.ConnectionString!, exerciseId, authenticatedStaff, assignedExerciseId);
}

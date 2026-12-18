namespace Pulse.WebApi.Tests.Features.Identity.Staff;

using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Tests.Data;

/// <summary>
/// identity-auth-roles/27 (#835, decision 1) — the HOST implies the organization of a slugless org sign-in, over REAL SQL.
/// A host that resolved to an exercise scopes the sign-in to that exercise's organization (one candidate, never an org
/// choice); a non-org-admin enrolled in the host exercise lands on it, otherwise on their most recently used enrollment;
/// an org admin still gets org scope. An explicit slug beats the host, and an unresolved (or unknown) host keeps the
/// slugless email-first behaviour. The host path spends the same fixed PBKDF2 work as every other path (#602 M-2 / M-5).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class OrgStaffLoginHostImpliedTests
{
    private const string WrongPassword = "a guess that matches nothing";

    private readonly OrgSignInTestKit _kit;

    public OrgStaffLoginHostImpliedTests(MsSqlContainerFixture fixture) => _kit = new OrgSignInTestKit(fixture);

    [RequiresDockerFact]
    public async Task HostExercise_ScopesTheSluglessSignInToItsOrganization_AMultiOrgPersonGetsNoChoice_AndLandsOnTheHostExercise()
    {
        var world = await SeedTwoOrgPersonAsync();
        await _kit.SeedEnrollmentAsync(world.HostExercise, world.PersonA, "evaluator");
        await _kit.SeedEnrollmentAsync(world.OtherExerciseA, world.PersonA, "planner");

        // The OTHER exercise is the most recently used one: the host exercise must still win.
        await _kit.SeedPastStaffSessionAsync(world.PersonA, world.OtherExerciseA, DateTimeOffset.UtcNow.AddMinutes(-10));

        await using var context = _kit.Context();
        var issuer = new RecordingSessionIssuer();
        var result = await OrgSignInTestKit.Service(context, issuer).LoginAsync(
            Slugless(world.Email, OrgSignInTestKit.Password), remoteIp: null, hostExerciseId: world.HostExercise);

        result.Outcome.Should().Be(
            OrgStaffLoginOutcome.Authenticated, "the host's organization stands in for a slug, so a two-org person gets no choice");
        issuer.LastRequest!.StaffUserId.Should().Be(world.PersonA, "the host exercise's organization's person signs in");
        issuer.LastRequest.ExerciseId.Should().Be(world.HostExercise, "an enrollment in the host exercise is preferred over the MRU");
        issuer.LastRequest.Role.Should().Be("evaluator");
    }

    [RequiresDockerFact]
    public async Task HostExercise_NotEnrolledThere_LandsOnTheMostRecentlyUsedEnrollmentOfTheHostOrganization()
    {
        var world = await SeedTwoOrgPersonAsync();
        var secondExerciseA = await _kit.SeedExerciseAsync(world.OrgA);
        await _kit.SeedEnrollmentAsync(world.OtherExerciseA, world.PersonA, "planner", DateTimeOffset.UtcNow.AddDays(-1));
        await _kit.SeedEnrollmentAsync(secondExerciseA, world.PersonA, "controller", DateTimeOffset.UtcNow.AddDays(-2));
        await _kit.SeedPastStaffSessionAsync(world.PersonA, secondExerciseA, DateTimeOffset.UtcNow.AddMinutes(-5));
        await _kit.SeedPastStaffSessionAsync(world.PersonA, world.OtherExerciseA, DateTimeOffset.UtcNow.AddHours(-3));

        await using var context = _kit.Context();
        var issuer = new RecordingSessionIssuer();
        var result = await OrgSignInTestKit.Service(context, issuer).LoginAsync(
            Slugless(world.Email, OrgSignInTestKit.Password), remoteIp: null, hostExerciseId: world.HostExercise);

        result.Outcome.Should().Be(OrgStaffLoginOutcome.Authenticated);
        issuer.LastRequest!.StaffUserId.Should().Be(world.PersonA);
        issuer.LastRequest.ExerciseId.Should().Be(secondExerciseA, "with no host enrollment the most recently used enrollment wins, as before");
        issuer.LastRequest.Role.Should().Be("controller");
    }

    [RequiresDockerFact]
    public async Task ExplicitSlug_BeatsTheHost()
    {
        var world = await SeedTwoOrgPersonAsync();
        await _kit.SeedEnrollmentAsync(world.HostExercise, world.PersonA, "evaluator");
        await _kit.SeedEnrollmentAsync(world.ExerciseB, world.PersonB, "planner");

        await using var context = _kit.Context();
        var issuer = new RecordingSessionIssuer();
        var result = await OrgSignInTestKit.Service(context, issuer).LoginAsync(
            new StaffLoginRequest { OrgSlug = world.SlugB, Email = world.Email, Password = OrgSignInTestKit.Password },
            remoteIp: null,
            hostExerciseId: world.HostExercise);

        result.Outcome.Should().Be(OrgStaffLoginOutcome.Authenticated);
        issuer.LastRequest!.StaffUserId.Should().Be(world.PersonB, "an explicit orgSlug always wins over the host's organization");
        issuer.LastRequest.ExerciseId.Should().Be(world.ExerciseB);
    }

    [RequiresDockerFact]
    public async Task UnresolvedOrUnknownHost_KeepsTheSluglessBehaviour_TheTwoOrgPersonGetsTheOrgChoice()
    {
        var world = await SeedTwoOrgPersonAsync();
        await _kit.SeedEnrollmentAsync(world.HostExercise, world.PersonA, "evaluator");
        await _kit.SeedEnrollmentAsync(world.ExerciseB, world.PersonB, "planner");

        foreach (var host in new Guid?[] { null, Guid.NewGuid() })
        {
            await using var context = _kit.Context();
            var issuer = new RecordingSessionIssuer();
            var result = await OrgSignInTestKit.Service(context, issuer).LoginAsync(
                Slugless(world.Email, OrgSignInTestKit.Password), remoteIp: null, hostExerciseId: host);

            result.Outcome.Should().Be(
                OrgStaffLoginOutcome.ChoiceRequired,
                "a host that resolved to no exercise (or to one that no longer exists) keeps the email-first org choice");
            issuer.IssueCount.Should().Be(0);
        }
    }

    [RequiresDockerFact]
    public async Task OrgAdmin_OnAnExerciseHost_StillGetsOrgScope()
    {
        var org = await _kit.SeedOrganizationAsync();
        var hostExercise = await _kit.SeedExerciseAsync(org.Id);
        var email = OrgSignInTestKit.NewEmail();
        var admin = await _kit.SeedPersonAsync(org.Id, email, orgRole: Person.OrgAdminRole);
        await _kit.SeedEnrollmentAsync(hostExercise, admin, "planner");

        await using var context = _kit.Context();
        var issuer = new RecordingSessionIssuer();
        var result = await OrgSignInTestKit.Service(context, issuer).LoginAsync(
            Slugless(email, OrgSignInTestKit.Password), remoteIp: null, hostExerciseId: hostExercise);

        result.Outcome.Should().Be(OrgStaffLoginOutcome.Authenticated);
        issuer.LastRequest!.ExerciseId.Should().BeNull("an org admin lands at org scope even on an exercise host they are enrolled in");
        issuer.LastRequest.Role.Should().Be(Person.OrgAdminRole);
    }

    [RequiresDockerFact]
    public async Task PersonOfAnotherOrganization_OnAnExerciseHost_IsTheUniformRefusal_AndTheirOwnRowIsUntouched()
    {
        // Decision 1's accepted effect: the host's organization bounds the candidate lookup, so a person of another
        // organization is refused (they use /o/{slug}); nothing is counted against their own row.
        var hostOrg = await _kit.SeedOrganizationAsync();
        var hostExercise = await _kit.SeedExerciseAsync(hostOrg.Id);
        var homeOrg = await _kit.SeedOrganizationAsync();
        var homeExercise = await _kit.SeedExerciseAsync(homeOrg.Id);
        var email = OrgSignInTestKit.NewEmail();
        var person = await _kit.SeedPersonAsync(homeOrg.Id, email);
        await _kit.SeedEnrollmentAsync(homeExercise, person, "controller");

        await using var context = _kit.Context();
        var issuer = new RecordingSessionIssuer();
        var result = await OrgSignInTestKit.Service(context, issuer).LoginAsync(
            Slugless(email, OrgSignInTestKit.Password), remoteIp: null, hostExerciseId: hostExercise);

        result.Outcome.Should().Be(OrgStaffLoginOutcome.Rejected);
        issuer.IssueCount.Should().Be(0);
        await using var read = _kit.Context();
        (await read.People.SingleAsync(p => p.Id == person)).FailedLoginCount.Should().Be(0);
    }

    [RequiresDockerFact]
    public async Task HostImpliedSignIn_SpendsTheFixedSlowHashWork_ForEveryOutcome()
    {
        var world = await SeedTwoOrgPersonAsync();
        await _kit.SeedEnrollmentAsync(world.HostExercise, world.PersonA, "evaluator");
        var foreignOrg = await _kit.SeedOrganizationAsync();
        var foreignEmail = OrgSignInTestKit.NewEmail();
        await _kit.SeedPersonAsync(foreignOrg.Id, foreignEmail);

        var counts = new Dictionary<string, int>
        {
            ["host org, right password"] = await CountAsync(Slugless(world.Email, OrgSignInTestKit.Password), world.HostExercise, OrgStaffLoginOutcome.Authenticated),
            ["host org, wrong password"] = await CountAsync(Slugless(world.Email, WrongPassword), world.HostExercise, OrgStaffLoginOutcome.Rejected),
            ["unknown email"] = await CountAsync(Slugless(OrgSignInTestKit.NewEmail(), WrongPassword), world.HostExercise, OrgStaffLoginOutcome.Rejected),
            ["person of another org"] = await CountAsync(Slugless(foreignEmail, OrgSignInTestKit.Password), world.HostExercise, OrgStaffLoginOutcome.Rejected),
        };

        counts.Should().AllSatisfy(pair => pair.Value.Should().Be(
            OrgStaffLoginService.SlowVerificationsPerAttempt,
            "\"{0}\" on the host path must cost exactly the fixed PBKDF2 work",
            pair.Key));
    }

    private static StaffLoginRequest Slugless(string email, string password) => new() { Email = email, Password = password };

    private async Task<int> CountAsync(StaffLoginRequest request, Guid hostExerciseId, OrgStaffLoginOutcome expected)
    {
        var hasher = new CountingPasswordHasher();
        await using var context = _kit.Context();
        var result = await OrgSignInTestKit.Service(context, new RecordingSessionIssuer(), hasher: hasher)
            .LoginAsync(request, remoteIp: "203.0.113.7", hostExerciseId: hostExerciseId);

        result.Outcome.Should().Be(expected, "the scenario must take the path it claims to measure");
        return hasher.Verifications;
    }

    /// <summary>
    /// One email in TWO organizations (same password): org A holds the host exercise and another exercise, org B one
    /// exercise. No enrollments — each test adds its own.
    /// </summary>
    private async Task<TwoOrgWorld> SeedTwoOrgPersonAsync()
    {
        var orgA = await _kit.SeedOrganizationAsync();
        var orgB = await _kit.SeedOrganizationAsync();
        var hostExercise = await _kit.SeedExerciseAsync(orgA.Id);
        var otherExerciseA = await _kit.SeedExerciseAsync(orgA.Id);
        var exerciseB = await _kit.SeedExerciseAsync(orgB.Id);
        var email = OrgSignInTestKit.NewEmail();
        var personA = await _kit.SeedPersonAsync(orgA.Id, email);
        var personB = await _kit.SeedPersonAsync(orgB.Id, email);
        return new TwoOrgWorld(orgA.Id, orgB.Slug, email, personA, personB, hostExercise, otherExerciseA, exerciseB);
    }

    private sealed record TwoOrgWorld(
        Guid OrgA,
        string SlugB,
        string Email,
        Guid PersonA,
        Guid PersonB,
        Guid HostExercise,
        Guid OtherExerciseA,
        Guid ExerciseB);
}

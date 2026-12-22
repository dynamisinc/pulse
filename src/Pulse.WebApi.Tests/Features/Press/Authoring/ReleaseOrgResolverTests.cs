namespace Pulse.WebApi.Tests.Features.Press.Authoring;

using System;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Media.Documents;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 04: who may release as which org (<see cref="ReleaseOrgResolver"/>, the ONLY place it is decided), the
/// orgs route's shape, and the participant document gate built on it.
/// </summary>
public sealed class ReleaseOrgResolverTests
{
    [Fact]
    public async Task AGrantedHuman_ListsTheOrg_ProvisioningItsNewsroomUnderTheWireRoom()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        using var scope = world.Press.InA();

        var orgs = await Resolver(scope).ListOrgsAsync(Author);

        var newsroom = await world.NewsroomAsync();
        orgs.Should().ContainSingle().Which.Should().Be(new ReleaseOrg(world.Org, newsroom.Id, newsroom.Name, "fultonem"));
        newsroom.ParentOutletId.Should().Be(world.Press.WireRoomId);
        (await Resolver(scope).CanReleaseAsync(Author, world.Org)).Should().BeTrue();
        (await Resolver(scope).CanReleaseAsync(Author, Guid.NewGuid())).Should().BeFalse();
    }

    [Fact]
    public async Task NoGrant_ForADisabledAccount_ADeletedEnrollment_ANonPioRole_OrAnUnknownHuman()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        await world.Press.AddAuthorAsync(world.ExerciseId, world.Org, "human-disabled", disabled: true);
        await world.Press.AddAuthorAsync(world.ExerciseId, world.Org, "human-removed", enrollmentDeleted: true);
        await world.Press.AddAuthorAsync(world.ExerciseId, world.Org, "human-participant", role: EnrollmentRoles.Participant);
        using var scope = world.Press.InA();
        var resolver = Resolver(scope);

        foreach (var human in new[] { "human-disabled", "human-removed", "human-participant", Outsider, " " })
        {
            (await resolver.ListOrgsAsync(human)).Should().BeEmpty(human);
            (await resolver.CanReleaseAsync(human, world.Org)).Should().BeFalse(human);
        }
    }

    [Fact]
    public async Task AnAccountWithNoActingHumanId_IsGrantedByItsAccountId()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var accountId = await world.Press.AddAuthorAsync(world.ExerciseId, world.Org, humanId: null);
        using var scope = world.Press.InA();

        (await Resolver(scope).CanReleaseAsync(accountId.ToString(), world.Org)).Should().BeTrue("the session issuer's COR-018 rule");
    }

    [Fact]
    public async Task AGrantInAnotherExercise_GrantsNothingHere_AndAnUnsetScopeSeesNothing()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        await world.Press.AddAuthorAsync(world.Press.OtherExerciseId, world.Org, "human-b");

        using (var a = world.Press.InA())
        {
            (await Resolver(a).ListOrgsAsync("human-b")).Should().BeEmpty("the grant lives in exercise B");
        }

        using (var b = world.Press.In(world.Press.OtherExerciseId))
        {
            (await Resolver(b).CanReleaseAsync(Author, world.Org)).Should().BeFalse("exercise A's account is invisible in B");
        }

        using var none = world.Press.In(null);
        (await Resolver(none).ListOrgsAsync(Author)).Should().BeEmpty("an unresolved scope fails closed");
    }

    [Fact]
    public async Task ADisabledNewsroom_DropsTheOrgFromTheList_ButKeepsTheGrant()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        using (var scope = world.Press.InA())
        {
            await Resolver(scope).ListOrgsAsync(Author);
            var newsroom = await scope.Db.Outlets.SingleAsync(o => o.PairedPersonaId == world.Org);
            newsroom.Enabled = false;
            await scope.Db.SaveChangesAsync();
        }

        using var read = world.Press.InA();
        (await Resolver(read).ListOrgsAsync(Author)).Should().BeEmpty();
        (await Resolver(read).CanReleaseAsync(Author, world.Org)).Should().BeTrue("visibility of existing releases is by grant");
    }

    [Fact]
    public async Task TheOrgsRoute_ProjectsHandlesAndTheLetterhead_WithApprovalOff()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        using var scope = world.Press.InA();

        var result = await Service(scope).ListOrgsAsync(Author);
        var none = await Service(scope).ListOrgsAsync(Outsider);

        var org = result.Value!.Should().ContainSingle().Subject;
        org.PersonaId.Should().Be(world.Org.ToString());
        org.Handle.Should().Be("@fultonem");
        org.PairedHandle.Should().Be("@fultonem");
        org.ApprovalRequired.Should().BeFalse("approval routing is story 06's");
        org.Letterhead.Should().NotBeNull();
        none.Outcome.Should().Be(ReleaseAuthorOutcome.Forbidden);
    }

    [Fact]
    public async Task TheDocumentGate_AdmitsOnlyAHumanWhoMayReleaseAsAnOrg_InTheResolvedExercise()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        using var scope = world.Press.InA();
        var gate = scope.Services.GetRequiredService<IDocumentUploadAuthorizer>();

        gate.Should().BeOfType<PressDocumentUploadAuthorizer>();
        (await gate.CanUploadAsync(new DocumentUploadRequest(world.ExerciseId, Author, world.Org), default)).Should().BeTrue();
        (await gate.CanUploadAsync(new DocumentUploadRequest(world.ExerciseId, Outsider, Guid.NewGuid()), default)).Should().BeFalse();
        (await gate.CanUploadAsync(new DocumentUploadRequest(world.Press.OtherExerciseId, Author, world.Org), default))
            .Should().BeFalse("a request naming another exercise than the scope fails closed");
    }

    [Fact]
    public async Task TheDocumentGate_IsClosedWhenPressIsOff_AndProvisionsNothing()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        await world.SetExerciseAsync("live", "social");
        using var scope = world.Press.InA();

        var allowed = await scope.Services.GetRequiredService<IDocumentUploadAuthorizer>()
            .CanUploadAsync(new DocumentUploadRequest(world.ExerciseId, Author, world.Org), default);

        allowed.Should().BeFalse("/api/media/documents is not behind the press switch, so the gate checks it");
        (await scope.Db.Outlets.AnyAsync(o => o.PairedPersonaId == world.Org)).Should().BeFalse(
            "the channel check runs before the org read, so no newsroom is provisioned in a press-off exercise");
    }

    [Fact]
    public async Task APausedWorld_ProvisionsNothing_SoTheOrgIsOfferedOnlyOnceItResumes()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        await world.SetExerciseAsync("paused", "social,press");

        using (var paused = world.Press.InA())
        {
            (await Resolver(paused).ListOrgsAsync(Author)).Should().BeEmpty();
            (await paused.Db.Outlets.AnyAsync(o => o.PairedPersonaId == world.Org)).Should().BeFalse(
                "a GET never provisions while participant writes are refused");
            (await Resolver(paused).CanReleaseAsync(Author, world.Org)).Should().BeTrue("the grant itself is unchanged");
        }

        await world.SetExerciseAsync("live", "social,press");
        using var live = world.Press.InA();
        (await Resolver(live).ListOrgsAsync(Author)).Should().ContainSingle();
    }

    private static IReleaseOrgResolver Resolver(Channels.Publish.FunnelHarness.Scope scope) =>
        scope.Services.GetRequiredService<IReleaseOrgResolver>();
}

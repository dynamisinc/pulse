namespace Pulse.WebApi.Tests.Features.Press.Approval;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Press.Approval;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Xunit;

/// <summary>
/// Press-room story 06 (#742): the per-exercise approval settings (PRS-021, D4-007 #1) and the press staff gate.
/// </summary>
public sealed class PressApprovalSettingsTests
{
    [Fact]
    public async Task BeforeTheFirstSave_TheSettingsAreOff_AtVersion0()
    {
        using var world = await ApprovalWorld.CreateAsync(enabled: false);
        await world.DraftAsync(); // provisions the org's newsroom: a publishing org

        var settings = await world.SettingsAsync();

        settings.Enabled.Should().BeFalse("approval is off by default (PRS-016)");
        settings.DefaultApprover.Should().BeNull();
        settings.AllowSelfApproval.Should().BeFalse();
        settings.Version.Should().Be(0);
        settings.UpdatedAt.Should().BeNull();
        settings.Orgs.Should().ContainSingle().Which.Name.Should().Be(Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld.OrgName);
        settings.Orgs[0].EffectiveRequired.Should().BeFalse();
    }

    [Fact]
    public async Task ASave_BumpsTheVersion_EmitsOneSteeringAction_AndAStaleVersionIs409WithTheCurrentSettings()
    {
        using var world = await ApprovalWorld.CreateAsync(enabled: false);
        await world.DraftAsync(); // provisions the org's newsroom: a publishing org
        var route = new PressApproverRouteDto { PersonaId = world.Counsel.ToString() };

        var saved = await world.SaveSettingsAsync(new PressApprovalSettingsWriteRequest { Enabled = true, DefaultApprover = route, Version = 0 });

        saved.Outcome.Should().Be(PressSettingsOutcome.Ok, string.Join("; ", saved.Errors));
        saved.Value!.Version.Should().Be(1);
        saved.Value.Enabled.Should().BeTrue();
        saved.Value.Orgs.Single().EffectiveRequired.Should().BeTrue();
        saved.Value.Orgs.Single().EffectiveApprover!.PersonaId.Should().Be(world.Counsel.ToString());
        var steering = (await world.Press.Funnel.EventsAsync()).Where(e => e.EventType == "steering_action").ToList();
        steering.Should().ContainSingle();
        steering[0].Actor.ActingHumanId.Should().Be(world.StaffUserId.ToString());
        JsonNode.Parse(steering[0].Payload!)!["action"]!.GetValue<string>().Should().Be("press_approval_settings");

        var stale = await world.SaveSettingsAsync(new PressApprovalSettingsWriteRequest { Enabled = false, Version = 0 });
        stale.Outcome.Should().Be(PressSettingsOutcome.Conflict);
        stale.Errors.Should().Equal(PressApprovalSettingsService.StaleVersionMessage);
        stale.Value!.Version.Should().Be(1, "the 409 carries the settings as they are now");
        (await world.SettingsAsync()).Enabled.Should().BeTrue("the stale write changed nothing");
    }

    public static TheoryData<string, string> InvalidWrites() => new()
    {
        { "noEnabled", PressApprovalSettingsService.EnabledRequiredMessage },
        { "noVersion", PressApprovalSettingsService.VersionRequiredMessage },
        { "bothRoleAndPersona", PressApprovalSettingsService.RouteMessage },
        { "staffRole", PressApprovalSettingsService.RouteMessage },
        { "unknownPersona", PressApprovalSettingsService.RouteMessage },
        { "unknownOrg", PressApprovalSettingsService.OrgMessage },
        { "duplicateOrg", PressApprovalSettingsService.OrgMessage },
        { "enabledWithoutApprover", PressApprovalSettingsService.DefaultApproverRequiredMessage },
        { "enabledWithOnlyOrgApprovers", PressApprovalSettingsService.DefaultApproverRequiredMessage },
        { "orgRequiredWithoutApprover", PressApprovalSettingsService.ApproverRequiredMessage },
    };

    [Theory]
    [MemberData(nameof(InvalidWrites))]
    public async Task AnInvalidWrite_Is400_AndChangesNothing(string shape, string message)
    {
        using var world = await ApprovalWorld.CreateAsync(enabled: false);
        var counsel = world.Counsel.ToString();
        var org = world.Org.ToString();
        var request = shape switch
        {
            "noEnabled" => new PressApprovalSettingsWriteRequest { Version = 0 },
            "noVersion" => new PressApprovalSettingsWriteRequest { Enabled = false },
            "bothRoleAndPersona" => Write(new PressApproverRouteDto { Role = "pio", PersonaId = counsel }),
            "staffRole" => Write(new PressApproverRouteDto { Role = EnrollmentRoles.Controller }),
            "unknownPersona" => Write(new PressApproverRouteDto { PersonaId = Guid.NewGuid().ToString() }),
            "unknownOrg" => Write(new PressApproverRouteDto { PersonaId = counsel }, [new PressApprovalOrgSettingWrite { OrgPersonaId = Guid.NewGuid().ToString() }]),
            "duplicateOrg" => Write(
                new PressApproverRouteDto { PersonaId = counsel },
                [new PressApprovalOrgSettingWrite { OrgPersonaId = org }, new PressApprovalOrgSettingWrite { OrgPersonaId = org }]),
            "enabledWithoutApprover" => new PressApprovalSettingsWriteRequest { Enabled = true, Version = 0 },
            "enabledWithOnlyOrgApprovers" => new PressApprovalSettingsWriteRequest
            {
                Enabled = true,
                Orgs = [new PressApprovalOrgSettingWrite { OrgPersonaId = org, Approver = new PressApproverRouteDto { PersonaId = counsel } }],
                Version = 0,
            },
            "orgRequiredWithoutApprover" => new PressApprovalSettingsWriteRequest
            {
                Enabled = false, Orgs = [new PressApprovalOrgSettingWrite { OrgPersonaId = org, Required = true }], Version = 0,
            },
            _ => throw new ArgumentOutOfRangeException(nameof(shape)),
        };

        var result = await world.SaveSettingsAsync(request);

        result.Outcome.Should().Be(PressSettingsOutcome.Invalid);
        result.Errors.Should().Equal(message);
        (await world.SettingsAsync()).Version.Should().Be(0);
    }

    [Fact]
    public async Task TheSettings_AreExerciseScoped()
    {
        using var world = await ApprovalWorld.CreateAsync();

        using var b = world.Press.In(world.Press.OtherExerciseId);
        var settings = await b.Services.GetRequiredService<PressApprovalSettingsService>().GetAsync();

        settings!.Enabled.Should().BeFalse("exercise A's settings never apply to B");
        settings.Version.Should().Be(0);
    }

    // ---- the staff gate (403 for anyone but an assigned controller) ----

    [Fact]
    public async Task TheStaffFilter_401WithoutASession_403ForAParticipant_403ForAnUnassignedOrNonControllerStaff()
    {
        using var world = await ApprovalWorld.CreateAsync(enabled: false);
        var staffUser = Guid.NewGuid();
        await AddStaffAsync(world, staffUser, EnrollmentRoles.Evaluator);

        (await RunAsync(world, null, staffUserId: null, requireController: true)).Should().Be(StatusCodes.Status401Unauthorized);
        (await RunAsync(world, "participant", staffUserId: null, requireController: true)).Should().Be(StatusCodes.Status403Forbidden);
        (await RunAsync(world, "staff", Guid.NewGuid(), requireController: false)).Should().Be(StatusCodes.Status403Forbidden, "not assigned");
        (await RunAsync(world, "staff", staffUser, requireController: true)).Should().Be(StatusCodes.Status403Forbidden, "an evaluator is not a controller");
        (await RunAsync(world, "staff", staffUser, requireController: false)).Should().Be(StatusCodes.Status200OK, "any assigned staff reads the audit");
    }

    [Theory]
    [InlineData(EnrollmentRoles.Controller, true)]
    [InlineData(EnrollmentRoles.Planner, true)]
    [InlineData(EnrollmentRoles.Evaluator, true)]
    public async Task TheSettingsRead_AdmitsControllerPlannerAndEvaluator_ButTheWriteOnlyAController(string role, bool reads)
    {
        using var world = await ApprovalWorld.CreateAsync(enabled: false);
        var staffUser = Guid.NewGuid();
        await AddStaffAsync(world, staffUser, role);

        (await RunAsync(world, "staff", staffUser, requireController: false, roles: PressStaffFilter.SettingsReaderRoles))
            .Should().Be(reads ? StatusCodes.Status200OK : StatusCodes.Status403Forbidden);
        (await RunAsync(world, "staff", staffUser, requireController: true))
            .Should().Be(role == EnrollmentRoles.Controller ? StatusCodes.Status200OK : StatusCodes.Status403Forbidden, "only a controller writes");
        (await RunAsync(world, "participant", staffUserId: null, requireController: false, roles: PressStaffFilter.SettingsReaderRoles))
            .Should().Be(StatusCodes.Status403Forbidden, "participants never read the settings");
        (await RunAsync(world, null, staffUserId: null, requireController: false, roles: PressStaffFilter.SettingsReaderRoles))
            .Should().Be(StatusCodes.Status401Unauthorized);
    }

    [Fact]
    public async Task TheSettings_CountEachOrgsPendingAndUnapprovedScheduledReleases()
    {
        using var world = await ApprovalWorld.CreateAsync(enabled: false);
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var scheduled = await world.DraftAsync("Scheduled before approval");
        (await world.ScheduleAsync(ReleaseAuthorWorld.Author, scheduled.Id, scheduled.Version, FunnelHarness.ScenarioStart.AddHours(1)))
            .Outcome.Should().Be(ReleasePublishOutcome.Ok);
        await world.RouteAsync(new PressApproverRouteDto { PersonaId = world.Counsel.ToString() });
        await world.SubmittedAsync();

        var org = (await world.SettingsAsync()).Orgs.Single(o => o.OrgPersonaId == world.Org.ToString());

        org.PendingCount.Should().Be(1);
        org.ScheduledCount.Should().Be(1, "scheduled without an approval: the runner would hold it");
    }

    [Fact]
    public async Task TheStaffFilter_AdmitsAnAssignedController_AndRemembersTheStaffUser()
    {
        using var world = await ApprovalWorld.CreateAsync(enabled: false);
        var staffUser = Guid.NewGuid();
        await AddStaffAsync(world, staffUser, EnrollmentRoles.Controller);

        (await RunAsync(world, "staff", staffUser, requireController: true)).Should().Be(StatusCodes.Status200OK);
    }

    private static PressApprovalSettingsWriteRequest Write(PressApproverRouteDto route, IReadOnlyList<PressApprovalOrgSettingWrite>? orgs = null) =>
        new() { Enabled = true, DefaultApprover = route, Orgs = orgs, Version = 0 };

    private static async Task AddStaffAsync(ApprovalWorld world, Guid staffUser, string role)
    {
        using var scope = world.Press.InA();
        scope.Db.StaffUsers.Add(new StaffUser
        {
            Id = staffUser, OrganizationId = FunnelHarness.OrganizationId, ExternalSubject = "sub-" + staffUser, DisplayName = "Pat Staff",
        });
        scope.Db.Enrollments.Add(new Enrollment
        {
            Id = Guid.NewGuid(), ExerciseId = world.ExerciseId, Role = role, PersonId = staffUser, CreatedAt = FunnelHarness.WallStart,
        });
        await scope.Db.SaveChangesAsync();
    }

    /// <summary>Runs the filter in a request scope; 200 when it calls through (and the staff user was remembered).</summary>
    private static async Task<int> RunAsync(
        ApprovalWorld world, string? kind, Guid? staffUserId, bool requireController, IReadOnlyList<string>? roles = null)
    {
        world.Press.StaffUserId = kind == "staff" ? staffUserId : null;
        using var scope = world.Press.InA();
        var services = new OverlayProvider(scope.Services);
        var context = new DefaultHttpContext { RequestServices = services };
        if (kind is not null)
        {
            context.User = SessionPrincipal.Create(new AuthenticatedSession
            {
                SessionId = Guid.NewGuid(),
                ExerciseId = world.ExerciseId,
                Kind = kind,
                StaffUserId = staffUserId,
                PrincipalId = (staffUserId ?? Guid.NewGuid()).ToString(),
                ActingHumanId = kind == "staff" ? staffUserId!.Value.ToString() : "human-participant",
            });
        }

        var filter = roles is null ? new PressStaffFilter(requireController) : new PressStaffFilter(roles);
        var result = await filter.InvokeAsync(
            new DefaultEndpointFilterInvocationContext(context),
            _ => ValueTask.FromResult<object?>(Results.Ok()));
        if (result is IStatusCodeHttpResult { StatusCode: { } status })
        {
            if (status == StatusCodes.Status200OK)
            {
                PressStaffFilter.StaffUserOf(context).Should().Be(staffUserId);
            }

            return status;
        }

        throw new InvalidOperationException("The filter answered something without a status code.");
    }

    /// <summary>The scope's services, plus a <see cref="StaffAssignmentService"/> built from them when none is registered.</summary>
    private sealed class OverlayProvider(IServiceProvider inner) : IServiceProvider
    {
        public object? GetService(Type serviceType) =>
            inner.GetService(serviceType)
            ?? (serviceType == typeof(StaffAssignmentService) ? ActivatorUtilities.CreateInstance<StaffAssignmentService>(inner) : null);
    }
}

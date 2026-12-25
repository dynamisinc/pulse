namespace Pulse.WebApi.Tests.Features.Press.Evaluation;

using System;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Press.Evaluation;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;

/// <summary>
/// Press-room story 12 (#748), cold review W-4: the evaluation routes carry <see cref="PressEvaluatorRoleFilter"/>, proven in
/// memory, with no Docker. <c>AddEndpointFilter&lt;T&gt;()</c> compiles the filter into each endpoint's request delegate and
/// leaves no metadata naming it, so this maps the REAL <see cref="PressEvaluationEndpoints.MapPressEvaluation"/> onto a bare
/// route builder and runs each endpoint's delegate against the press harness: anonymous is 401, a participant 403, an
/// unenrolled staff user 403, and only an enrolled evaluator reaches the handler (200 for the list, the bare 404 for an
/// unknown id). The real-SQL matrix on the real <c>Program</c> stays in <c>PressEvaluationEndpointsSqlTests</c>.
/// </summary>
public sealed class PressEvaluationRouteFilterTests
{
    [Fact]
    public async Task EveryEvaluationRoute_IsGatedByThePressEvaluatorRoleFilter()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var evaluator = Guid.NewGuid();
        await EnrolAsync(world, evaluator, EnrollmentRoles.Evaluator);
        var endpoints = MappedStaffEndpoints();

        endpoints.Select(e => e.RoutePattern.RawText).Should().BeEquivalentTo(
            [PressEvaluationEndpoints.ReleasesRoute, PressEvaluationEndpoints.ReleaseRoute, PressEvaluationEndpoints.RevisionRoute]);

        foreach (var endpoint in endpoints)
        {
            var route = endpoint.RoutePattern.RawText;
            (await RunAsync(world, endpoint, kind: null, staffUserId: null)).Should().Be(StatusCodes.Status401Unauthorized, "{0}: no session", route);
            (await RunAsync(world, endpoint, "participant", null)).Should().Be(StatusCodes.Status403Forbidden, "{0}: a participant", route);
            (await RunAsync(world, endpoint, "staff", Guid.NewGuid())).Should().Be(StatusCodes.Status403Forbidden, "{0}: not enrolled", route);
            (await RunAsync(world, endpoint, "staff", evaluator)).Should().Be(
                route == PressEvaluationEndpoints.ReleasesRoute ? StatusCodes.Status200OK : StatusCodes.Status404NotFound,
                "{0}: an enrolled evaluator passes the gate and reaches the handler", route);
        }
    }

    /// <summary>The three staff evaluation endpoints, as the real <c>MapPressEvaluation()</c> maps them.</summary>
    private static RouteEndpoint[] MappedStaffEndpoints()
    {
        var app = WebApplication.CreateSlimBuilder().Build();
        app.MapPressEvaluation();
        return ((IEndpointRouteBuilder)app).DataSources
            .SelectMany(source => source.Endpoints)
            .OfType<RouteEndpoint>()
            .Where(e => e.RoutePattern.RawText != PressEvaluationEndpoints.DisclosureRoute)
            .ToArray();
    }

    private static async Task EnrolAsync(ReleaseAuthorWorld world, Guid staffUser, string role)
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

    /// <summary>Runs one endpoint's compiled delegate (filters included) in a request scope of exercise A.</summary>
    private static async Task<int> RunAsync(ReleaseAuthorWorld world, RouteEndpoint endpoint, string? kind, Guid? staffUserId)
    {
        world.Press.StaffUserId = kind == "staff" ? staffUserId : null;
        using var scope = world.Press.InA();
        var context = new DefaultHttpContext { RequestServices = scope.Services };
        context.Request.Method = HttpMethods.Get;
        context.Response.Body = new MemoryStream();
        context.Request.RouteValues["id"] = Guid.NewGuid().ToString();
        context.Request.RouteValues["number"] = "1";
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

        await endpoint.RequestDelegate!(context);
        return context.Response.StatusCode;
    }
}

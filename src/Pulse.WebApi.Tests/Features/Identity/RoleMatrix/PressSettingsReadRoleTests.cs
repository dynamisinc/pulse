namespace Pulse.WebApi.Tests.Features.Identity.RoleMatrix;

using System;
using System.Net;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Xunit;

/// <summary>
/// Press-room story 06 (#742), for story 14's console: the role row of the approval settings READ,
/// <c>GET /api/press/settings</c>, over the REAL <c>Program</c> host and real sessions. Controller (lead or not), planner and
/// evaluator read them; org-scope, participant, pio, view-only and anonymous callers are refused (401/403). The write
/// (<c>PUT</c>) stays controller-only: its row is in <see cref="RoleMatrixTests"/>, whose matrix enumerates mutating routes
/// only, so this read is a focused suite (as <see cref="PersonaHistoryReadRoleTests"/>).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PressSettingsReadRoleTests
{
    private readonly MsSqlContainerFixture _fixture;

    public PressSettingsReadRoleTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerTheory]
    [InlineData(MatrixRole.Planner, true)]
    [InlineData(MatrixRole.Controller, true)]
    [InlineData(MatrixRole.LeadController, true)]
    [InlineData(MatrixRole.Evaluator, true)]
    [InlineData(MatrixRole.OrgAdmin, false)]
    [InlineData(MatrixRole.Participant, false)]
    [InlineData(MatrixRole.Pio, false)]
    [InlineData(MatrixRole.ReadOnly, false)]
    [InlineData(MatrixRole.Anonymous, false)]
    public async Task SettingsRead_AnswersEachRoleAsTheMatrixSays(MatrixRole role, bool allowed)
    {
        var world = await RoleMatrixWorld.SeedAsync(_fixture, status: "live");
        using var host = new RoleMatrixHost(_fixture.ConnectionString!);
        using var client = world.Client(host, await world.TokenForAsync(role));

        using var response = await client.GetAsync(new Uri("/api/press/settings", UriKind.Relative));

        if (allowed)
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK, "{0} may read the approval settings", role);
        }
        else
        {
            response.StatusCode.Should().BeOneOf(
                [HttpStatusCode.Unauthorized, HttpStatusCode.Forbidden],
                "{0} must be refused the settings read before any handler work",
                role);
        }
    }
}

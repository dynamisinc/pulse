namespace Pulse.WebApi.Tests.Features.Identity.RoleMatrix;

using System;
using System.Net;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Xunit;

/// <summary>
/// Persona-management 04 (#56), review fold 2026-12-18: the role row of the staff history READ,
/// <c>GET /api/staff/personas/{personaId}/history</c>, over the REAL <c>Program</c> host and real sessions. Planner and
/// controller (lead or not) read the world's persona's history; org-scope, evaluator, participant, pio, view-only and
/// anonymous callers are refused (401/403). A read route, so it is a focused suite here (as
/// <see cref="ReadinessRoleTests"/>) rather than a row in <see cref="RoleMatrixTests"/>, whose matrix enumerates mutating
/// routes only (the history writes are rows there).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PersonaHistoryReadRoleTests
{
    private readonly MsSqlContainerFixture _fixture;

    public PersonaHistoryReadRoleTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerTheory]
    [InlineData(MatrixRole.Planner, true)]
    [InlineData(MatrixRole.Controller, true)]
    [InlineData(MatrixRole.LeadController, true)]
    [InlineData(MatrixRole.Evaluator, false)]
    [InlineData(MatrixRole.OrgAdmin, false)]
    [InlineData(MatrixRole.Participant, false)]
    [InlineData(MatrixRole.Pio, false)]
    [InlineData(MatrixRole.ReadOnly, false)]
    [InlineData(MatrixRole.Anonymous, false)]
    public async Task PersonaReads_AnswerEachRoleAsTheMatrixSays(MatrixRole role, bool allowed)
    {
        var world = await RoleMatrixWorld.SeedAsync(_fixture, status: "build");
        using var host = new RoleMatrixHost(_fixture.ConnectionString!);
        using var client = world.Client(host, await world.TokenForAsync(role));

        foreach (var read in new[] { "history", "used" })
        {
            using var response = await client.GetAsync(
                new Uri($"/api/staff/personas/{world.PersonaId}/{read}", UriKind.Relative));

            if (allowed)
            {
                response.StatusCode.Should().Be(HttpStatusCode.OK, "{0} may read the persona's {1}", role, read);
            }
            else
            {
                response.StatusCode.Should().BeOneOf(
                    [HttpStatusCode.Unauthorized, HttpStatusCode.Forbidden],
                    "{0} must be refused the staff {1} read before any handler work",
                    role,
                    read);
            }
        }
    }
}

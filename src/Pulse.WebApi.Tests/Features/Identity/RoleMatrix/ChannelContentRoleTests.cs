namespace Pulse.WebApi.Tests.Features.Identity.RoleMatrix;

using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Features.Identity.RoleMatrix;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;

/// <summary>
/// ADMIN-IDENTITY-MODEL §8.2 "Channel content" (COR-040), over the REAL <c>Program</c> host and real sessions: every channel
/// content write admits planner and controller in <c>build</c> and controller only from <c>staged</c> onward; an evaluator
/// never. <see cref="RoleMatrixTests"/> has the same routes in <c>live</c>.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class ChannelContentRoleTests
{
    // Every probe is refused by its handler (an empty body or an unknown id) except the two seeds, which may write.
    private static readonly string[] Routes =
    [
        "POST /api/outlets",
        "PUT /api/outlets/{id}",
        "DELETE /api/outlets/{id}",
        "POST /api/outlets/reorder",
        "POST /api/outlets/defaults",
        "POST /api/content-items",
        "PUT /api/content-items/{id}",
        "DELETE /api/content-items/{id}",
        "POST /api/content-items/{id}/publish",
        "POST /api/content-items/{id}/schedule",
        "POST /api/content-items/{id}/unschedule",
        "POST /api/content-items/{id}/retract",
        "POST /api/content-items/{id}/restore",
        "POST /api/content-items/{id}/revise",
        "POST /api/content-items/{id}/feature",
        "POST /api/content-items/feature/reorder",
        "POST /api/weather/zones",
        "PUT /api/weather/zones/{id}",
        "DELETE /api/weather/zones/{id}",
        "POST /api/weather/products/{id}/issue-update",
        "POST /api/weather/seed-sample-timeline",
        "POST /api/portal/filler/seed",
    ];

    private readonly MsSqlContainerFixture _fixture;

    public ChannelContentRoleTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerTheory]
    [InlineData("build", MatrixRole.Planner, true)]
    [InlineData("build", MatrixRole.Controller, true)]
    [InlineData("build", MatrixRole.Evaluator, false)]
    [InlineData("build", MatrixRole.Participant, false)]
    [InlineData("staged", MatrixRole.Planner, false)]
    [InlineData("staged", MatrixRole.Controller, true)]
    [InlineData("staged", MatrixRole.Evaluator, false)]
    [InlineData("paused", MatrixRole.Planner, false)]
    [InlineData("completed", MatrixRole.Planner, false)]
    public async Task EveryChannelContentWrite_FollowsSetupVsConduct(string state, MatrixRole role, bool allowed)
    {
        var world = await RoleMatrixWorld.SeedAsync(_fixture, status: state);
        using var host = new RoleMatrixHost(_fixture.ConnectionString!);
        using var client = world.Client(host, await world.TokenForAsync(role));
        var failures = new List<string>();

        foreach (var route in Routes)
        {
            var parts = route.Split(' ');
            using var request = new HttpRequestMessage(
                new HttpMethod(parts[0]), parts[1].Replace("{id}", Guid.NewGuid().ToString(), StringComparison.Ordinal));
            if (parts[0] != "DELETE")
            {
                request.Content = new StringContent("{}", Encoding.UTF8, "application/json");
            }

            using var response = await client.SendAsync(request);
            var refused = response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden;
            if (refused == allowed)
            {
                failures.Add($"{route}: {(int)response.StatusCode}");
            }
        }

        failures.Should().BeEmpty("{0} {1} write channel content in {2}", role, allowed ? "may" : "may not", state);
    }

    [RequiresDockerFact]
    public async Task APlannerSetsUpAndPublishesNewsInBuild_ThenIsToldAControllerTakesOver()
    {
        var world = await RoleMatrixWorld.SeedAsync(_fixture, status: "build");
        using var host = new RoleMatrixHost(_fixture.ConnectionString!);
        using var planner = world.Client(host, await world.TokenForAsync(MatrixRole.Planner));

        using var outlets = await planner.PostAsJsonAsync("/api/outlets/defaults", new { channelId = "news" });
        outlets.StatusCode.Should().Be(HttpStatusCode.OK, await outlets.Content.ReadAsStringAsync());
        var staffOutlets = await planner.GetFromJsonAsync<JsonElement>("/api/outlets/staff?channel=news");
        var outletId = (staffOutlets.ValueKind == JsonValueKind.Array ? staffOutlets : staffOutlets.GetProperty("items"))[0]
            .GetProperty("id").GetString();

        using var zone = await planner.PostAsJsonAsync("/api/weather/zones", new { slug = "north-county", name = "North County", kind = "county" });
        zone.StatusCode.Should().Be(HttpStatusCode.Created, await zone.Content.ReadAsStringAsync());

        var first = await CreateArticleAsync(planner, outletId!, "Water main break on Elm");
        using var published = await planner.PostAsJsonAsync($"/api/content-items/{first}/publish", new { });
        published.StatusCode.Should().Be(HttpStatusCode.OK, await published.Content.ReadAsStringAsync());
        var second = await CreateArticleAsync(planner, outletId!, "Bridge reopens");

        await world.SetStatusAsync("staged", null);

        using var refused = await planner.PostAsJsonAsync($"/api/content-items/{second}/publish", new { });
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await refused.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("detail").GetString()
            .Should().Be(ChannelContentRoleFilter.PlannerAfterBuildMessage);

        using var controller = world.Client(host, await world.TokenForAsync(MatrixRole.Controller));
        using var takenOver = await controller.PostAsJsonAsync($"/api/content-items/{second}/publish", new { });
        takenOver.StatusCode.Should().Be(HttpStatusCode.OK, "the controller carries on with the planner's draft");

        using var unstaged = await planner.PostAsJsonAsync("/api/staff/exercise-lifecycle/transition", new { to = "build" });
        unstaged.StatusCode.Should().Be(HttpStatusCode.OK, await unstaged.Content.ReadAsStringAsync());
        await CreateArticleAsync(planner, outletId!, "Unstaging gives the planner the channels back");
    }

    [Fact]
    public void AnUnreadableLifecycleState_AdmitsControllersOnly() =>
        ChannelContentRoleFilter.AdmittedIn(null).Should().BeEquivalentTo(ExerciseRoleSets.Controller);

    private static async Task<string> CreateArticleAsync(HttpClient client, string outletId, string headline)
    {
        using var response = await client.PostAsJsonAsync("/api/content-items", new
        {
            kind = "article",
            outletId,
            headline,
            bodyHtml = "<p>Crews are on scene.</p>",
            version = 0,
        });
        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync());
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
    }
}

namespace Pulse.WebApi.Tests.Features.Press.Authoring;

using System;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Features.Press;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Xunit;

/// <summary>
/// Press-room story 04 (re-review W-1 / S-3c): the HTTP mapping of <see cref="ReleaseAuthorOutcome.ServerError"/>. A 500 with
/// no detail and no refusal extensions; a create that COMMITTED adds the new id (ProblemDetails <c>id</c>) and a
/// <c>Location</c> header so the composer adopts it instead of retrying the POST. No Docker.
/// </summary>
public sealed class PressEndpointsResultMappingTests
{
    [Fact]
    public async Task AServerError_IsABare500_WithNoDetail_NoRefusalExtensions_AndNoId()
    {
        var (status, root, location) = await ExecuteAsync(
            PressEndpoints.ToResult(ReleaseAuthorResult.Refused<ReleaseAuthorDto>(ReleaseAuthorOutcome.ServerError)));

        status.Should().Be(StatusCodes.Status500InternalServerError);
        Keys(root).Should().NotContain(["detail", PressEndpoints.ErrorsExtension, PressEndpoints.ConflictItemExtension]);
        Keys(root).Should().NotContain(PressEndpoints.CommittedIdExtension, "a rolled-back write offers no id");
        location.Should().BeEmpty();
    }

    [Fact]
    public async Task ACommittedCreate_ThatCannotBeShown_Is500_WithTheNewIdAndALocation()
    {
        var id = Guid.NewGuid().ToString();

        var (status, root, location) = await ExecuteAsync(PressEndpoints.ToResult(
            new ReleaseAuthorResult<ReleaseAuthorDto> { Outcome = ReleaseAuthorOutcome.ServerError, CommittedId = id }));

        status.Should().Be(StatusCodes.Status500InternalServerError);
        root.GetProperty(PressEndpoints.CommittedIdExtension).GetString().Should().Be(id);
        location.Should().Be($"/api/press/releases/{id}");
        Keys(root).Should().NotContain(["detail", PressEndpoints.ErrorsExtension, PressEndpoints.ConflictItemExtension]);
    }

    private static string[] Keys(JsonElement root) => root.EnumerateObject().Select(p => p.Name).ToArray();

    private static async Task<(int Status, JsonElement Root, string Location)> ExecuteAsync(IResult result)
    {
        await using var services = new ServiceCollection().AddLogging().BuildServiceProvider();
        var context = new DefaultHttpContext { RequestServices = services };
        await using var body = new MemoryStream();
        context.Response.Body = body;
        await result.ExecuteAsync(context);
        body.Position = 0;
        using var document = await JsonDocument.ParseAsync(body);
        return (context.Response.StatusCode, document.RootElement.Clone(), context.Response.Headers.Location.ToString());
    }
}

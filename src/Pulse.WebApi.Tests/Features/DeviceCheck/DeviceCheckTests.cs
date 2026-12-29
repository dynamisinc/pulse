namespace Pulse.WebApi.Tests.Features.DeviceCheck;

using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.SignalR.Client;
using Pulse.WebApi.Features.DeviceCheck;
using Pulse.WebApi.Tests.Features.Identity.RoleMatrix;
using Xunit;

/// <summary>exercise-isolation story 09: the anonymous device check, over the real host with no database.</summary>
public sealed class DeviceCheckTests
{
    [Fact]
    public async Task Echo_WithNoSignIn_ReturnsTheValue_AndAPictureThatLoads()
    {
        using var host = new RoleMatrixHost(connectionString: null); // Development: the local picture store
        using var client = host.CreateClient();

        using var response = await client.PostAsJsonAsync(DeviceCheckEndpoints.Route, new { echo = "abc123" });

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var imageUrl = (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("imageUrl").GetString();
        using var image = await client.GetAsync(new Uri(imageUrl!));
        image.StatusCode.Should().Be(HttpStatusCode.OK);
        image.Content.Headers.ContentType!.MediaType.Should().Be("image/png");
    }

    [Fact]
    public async Task Echo_WithoutPictureStorage_SaysPicturesWereNotChecked()
    {
        using var root = new RoleMatrixHost(connectionString: null);
        using var host = root.WithWebHostBuilder(builder => builder.UseSetting("Azure:BlobStorage:Provider", "None"));
        using var client = host.CreateClient();

        using var response = await client.PostAsJsonAsync(DeviceCheckEndpoints.Route, new { echo = "abc123" });

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl!.NoStore.Should().BeTrue();
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("echo").GetString().Should().Be("abc123");
        body.GetProperty("imageUrl").ValueKind.Should().Be(JsonValueKind.Null, "no storage means pictures were not checked");
    }

    [Theory]
    [InlineData("")]
    [InlineData(null)]
    [InlineData("0123456789012345678901234567890123456789012345678901234567890123456789")]
    public async Task Echo_RefusesAnEmptyOrLongValue(string? echo)
    {
        using var host = new RoleMatrixHost(connectionString: null);
        using var client = host.CreateClient();

        using var response = await client.PostAsJsonAsync(DeviceCheckEndpoints.Route, new { echo });

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Hub_AnswersAVisitorWithNoSignIn()
    {
        using var host = new RoleMatrixHost(connectionString: null);
        await using var connection = new HubConnectionBuilder()
            .WithUrl(new Uri(host.Server.BaseAddress, DeviceCheckEndpoints.HubRoute), options =>
            {
                options.HttpMessageHandlerFactory = _ => host.Server.CreateHandler();
                options.Transports = HttpTransportType.LongPolling;
            })
            .Build();

        await connection.StartAsync();

        (await connection.InvokeAsync<bool>(nameof(DeviceCheckHub.Ping))).Should().BeTrue();
    }
}

namespace Pulse.WebApi.Tests.Features.Diagnostics;

using System.IO.Compression;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.Hosting;
using Pulse.WebApi.Features.Diagnostics;

public class ApiCompressionTests
{
    private static readonly string[] Cast = Enumerable.Repeat("Fairhaven resident", 500).ToArray();

    [Theory]
    [InlineData("br")]
    [InlineData("gzip")]
    public async Task ApiAnswer_ClientAcceptsCompression_IsCompressed(string encoding)
    {
        using var host = await StartAsync();

        using var response = await GetAsync(host, "/api/personas", encoding);

        Assert.Equal(encoding, Assert.Single(response.Content.Headers.ContentEncoding));
        await using var body = await response.Content.ReadAsStreamAsync();
        await using Stream json = encoding == "br"
            ? new BrotliStream(body, CompressionMode.Decompress)
            : new GZipStream(body, CompressionMode.Decompress);
        Assert.Equal(Cast, await System.Text.Json.JsonSerializer.DeserializeAsync<string[]>(json));
    }

    [Theory]
    [InlineData("/api/auth/join")]
    [InlineData("/api/auth/refresh")]
    [InlineData("/health")]
    public async Task SignInAnswer_IsNeverCompressed(string path)
    {
        using var host = await StartAsync();

        using var response = await GetAsync(host, path, "br");

        Assert.Empty(response.Content.Headers.ContentEncoding);
    }

    [Fact]
    public async Task NoStoreAnswer_WhichCanCarryACredential_IsNeverCompressed()
    {
        using var host = await StartAsync(cacheControl: "no-store");

        using var response = await GetAsync(host, "/api/staff/roster", "br");

        Assert.Empty(response.Content.Headers.ContentEncoding);
    }

    [Fact]
    public async Task ApiAnswer_ClientDoesNotAcceptCompression_IsPlain()
    {
        using var host = await StartAsync();

        using var response = await GetAsync(host, "/api/personas", encoding: null);

        Assert.Empty(response.Content.Headers.ContentEncoding);
    }

    private static async Task<HttpResponseMessage> GetAsync(IHost host, string path, string? encoding)
    {
        using var client = host.GetTestClient();
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        if (encoding is not null)
        {
            request.Headers.Add("Accept-Encoding", encoding);
        }

        return await client.SendAsync(request);
    }

    private static Task<IHost> StartAsync(string? cacheControl = null)
        => new HostBuilder()
            .ConfigureWebHost(web => web
                .UseTestServer()
                .ConfigureServices(services => services.AddApiCompression())
                .Configure(app =>
                {
                    app.UseApiCompression();
                    app.Run(context =>
                    {
                        context.Response.Headers.CacheControl = cacheControl;
                        return context.Response.WriteAsJsonAsync(Cast);
                    });
                }))
            .StartAsync();
}

namespace Pulse.SiteHost.Tests;

using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using FluentAssertions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.TestHost;

/// <summary>The site host answers as the Static Web App does, from the real <c>staticwebapp.config.json</c> (#679).</summary>
public sealed class StaticSiteTests : IAsyncLifetime
{
    private const string Page = "<!doctype html><title>Pulse</title>";
    private static readonly string Script = string.Concat(Enumerable.Repeat("console.log('pulse');", 200));

    private readonly string _folder = Directory.CreateTempSubdirectory("pulse-site").FullName;
    private WebApplication _app = null!;
    private HttpClient _client = null!;

    public async Task InitializeAsync()
    {
        Directory.CreateDirectory(Path.Combine(_folder, "assets"));
        await File.WriteAllTextAsync(Path.Combine(_folder, "index.html"), Page);
        await File.WriteAllTextAsync(Path.Combine(_folder, "assets", "app-1a2b.js"), Script);
        await File.WriteAllTextAsync(Path.Combine(_folder, "sw.js"), "self.skipWaiting()");
        await File.WriteAllBytesAsync(Path.Combine(_folder, "clip.mp4"), [.. Enumerable.Range(0, 100).Select(i => (byte)i)]);
        File.Copy(Path.Combine(AppContext.BaseDirectory, "staticwebapp.config.json"), Path.Combine(_folder, "staticwebapp.config.json"));

        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseTestServer();
        _app = builder.Build();
        _app.Run(StaticSite.Load(_folder).ServeAsync);
        await _app.StartAsync();
        _client = _app.GetTestClient();
    }

    public async Task DisposeAsync()
    {
        _client.Dispose();
        await _app.DisposeAsync();
        Directory.Delete(_folder, recursive: true);
    }

    [Theory]
    [InlineData("/")]
    [InlineData("/index.html")]
    [InlineData("/staff/sso")]
    [InlineData("/news/some.story-with-a-dot")]
    [InlineData("/join")]
    [InlineData("/join/some-token")]
    [InlineData("/join/guest/some-token")]
    public async Task APage_AtAnyAddress_IsTheSite(string path)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        request.Headers.Host = "flood-2027.pulse.example.com";
        using var response = await _client.SendAsync(request);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Content.Headers.ContentType!.ToString().Should().Be("text/html; charset=utf-8");
        (await response.Content.ReadAsStringAsync()).Should().Be(Page);
        Header(response, "Content-Security-Policy").Should().Contain("object-src 'none'");
        Header(response, "X-Content-Type-Options").Should().Be("nosniff");
        Header(response, "Strict-Transport-Security").Should().StartWith("max-age=");
    }

    [Theory]
    [InlineData("/join/some-token", "no-store", "no-referrer")]
    [InlineData("/join", "no-store", "no-referrer")]
    [InlineData("/sw.js", "no-cache", "strict-origin-when-cross-origin")]
    [InlineData("/", "public, must-revalidate, max-age=30", "strict-origin-when-cross-origin")]
    [InlineData("/assets/app-1a2b.js", "public, max-age=31536000, immutable", "strict-origin-when-cross-origin")]
    public async Task CachingAndReferrer_FollowTheSharedRules(string path, string cache, string referrer)
    {
        using var response = await _client.GetAsync(path);

        Header(response, "Cache-Control").Should().Be(cache);
        Header(response, "Referrer-Policy").Should().Be(referrer);
    }

    [Theory]
    [InlineData("/assets/gone-9z9z.js")]
    [InlineData("/assets/gone")]
    [InlineData("/deep/missing.png")]
    public async Task AMissingFile_Is404AndNeverCached(string path)
    {
        using var response = await _client.GetAsync(path);

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
        Header(response, "Cache-Control").Should().Be("no-store");
    }

    [Fact]
    public async Task TheRulesFile_IsNotServed() =>
        (await _client.GetStringAsync("/staticwebapp.config.json")).Should().Be(Page);

    [Theory]
    [InlineData("/../secret.txt")]
    [InlineData("/assets/../../secret.txt")]
    [InlineData("/..\\secret.txt")]
    public async Task APathOutsideTheSite_NeverReachesTheDisk(string path)
    {
        var secret = Path.Combine(Path.GetDirectoryName(_folder)!, "secret.txt");
        await File.WriteAllTextAsync(secret, "secret");

        // Set on the request itself: a client would tidy the path before sending it.
        var context = await _app.GetTestServer().SendAsync(request => request.Request.Path = path);
        using var reader = new StreamReader(context.Response.Body);

        (await reader.ReadToEndAsync()).Should().NotBe("secret");
        File.Delete(secret);
    }

    [Fact]
    public async Task AScript_IsCompressedWhenTheBrowserAsks()
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "/assets/app-1a2b.js");
        request.Headers.AcceptEncoding.ParseAdd("gzip, deflate, br");
        using var response = await _client.SendAsync(request);

        response.Content.Headers.ContentEncoding.Should().Equal("br");
        response.Headers.Vary.Should().Contain("Accept-Encoding");
        await using var brotli = new BrotliStream(await response.Content.ReadAsStreamAsync(), CompressionMode.Decompress);
        using var reader = new StreamReader(brotli, Encoding.UTF8);
        (await reader.ReadToEndAsync()).Should().Be(Script);

        using var plain = await _client.GetAsync("/assets/app-1a2b.js");
        plain.Content.Headers.ContentEncoding.Should().BeEmpty();
        (await plain.Content.ReadAsStringAsync()).Should().Be(Script);
        plain.Headers.ETag.Should().NotBe(response.Headers.ETag);
    }

    [Fact]
    public async Task AnUnchangedFile_IsNotSentAgain()
    {
        using var first = await _client.GetAsync("/");
        using var request = new HttpRequestMessage(HttpMethod.Get, "/");
        request.Headers.IfNoneMatch.Add(first.Headers.ETag!);
        using var second = await _client.SendAsync(request);

        second.StatusCode.Should().Be(HttpStatusCode.NotModified);
    }

    [Fact]
    public async Task AVideo_CanBeReadInParts()
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "/clip.mp4");
        request.Headers.Range = new RangeHeaderValue(10, 19);
        using var response = await _client.SendAsync(request);

        response.StatusCode.Should().Be(HttpStatusCode.PartialContent);
        (await response.Content.ReadAsByteArrayAsync()).Should().Equal(Enumerable.Range(10, 10).Select(i => (byte)i));
    }

    [Fact]
    public async Task OnlyReading_IsAllowed()
    {
        using var post = await _client.PostAsync("/login", new StringContent("x"));
        post.StatusCode.Should().Be(HttpStatusCode.MethodNotAllowed);

        using var head = await _client.SendAsync(new HttpRequestMessage(HttpMethod.Head, "/"));
        head.StatusCode.Should().Be(HttpStatusCode.OK);
        (await head.Content.ReadAsByteArrayAsync()).Should().BeEmpty();
    }

    [Theory]
    [InlineData("""{ "routes": [{ "route": "/a", "redirect": "/b" }] }""")]
    [InlineData("""{ "responseOverrides": {} }""")]
    [InlineData("""{ "routes": [{ "rewrite": "/b" }] }""")]
    public void ARuleThisHostDoesNotKnow_IsRefused(string json) =>
        FluentActions.Invoking(() => SiteRules.Parse(json)).Should().Throw<JsonException>();

    [Fact]
    public void AFolderWithNoSite_IsRefused()
    {
        var empty = Directory.CreateTempSubdirectory("pulse-empty").FullName;
        FluentActions.Invoking(() => StaticSite.Load(empty)).Should().Throw<InvalidOperationException>();
        FluentActions.Invoking(() => StaticSite.Load(Path.Combine(empty, "none"))).Should().Throw<InvalidOperationException>();
        Directory.Delete(empty);
    }

    private static string? Header(HttpResponseMessage response, string name) =>
        response.Headers.NonValidated.TryGetValues(name, out var values) ? values.ToString() : null;
}

namespace Pulse.WebApi.Tests.Features.ExerciseResolution;

using System;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Primitives;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.ExerciseResolution;

/// <summary>
/// #322 (Tier-2): the site a request names decides its exercise instead of <c>Host</c>, and every unusable name fails
/// closed. The API host here IS a provisioned exercise address, as in UAT, so any fallback to it would show as a
/// resolved exercise.
/// </summary>
public class RequestedSiteTests
{
    private const string ApiHost = "api.example.com";
    private const string SiteB = "site-b.example.com";

    private static readonly Guid ExerciseOfApiHost = Guid.NewGuid();
    private static readonly Guid ExerciseB = Guid.NewGuid();

    [Fact]
    public async Task NoSiteNamed_UsesHost_AsBefore()
        => (await ResolveAsync("/api/x")).Should().Be(ExerciseOfApiHost);

    [Theory]
    [InlineData(SiteB)]
    [InlineData("SITE-B.example.com")]
    public async Task NamedSite_ResolvesInsteadOfHost(string site)
        => (await ResolveAsync("/api/x", header: site)).Should().Be(ExerciseB);

    [Theory]
    [InlineData("")]
    [InlineData(" ")]
    [InlineData("unknown.example.com")]
    [InlineData("site-b.example.com:443")]
    [InlineData("https://site-b.example.com")]
    [InlineData("site-b.example.com,site-b.example.com")]
    [InlineData("site-b.example.com, api.example.com")]
    [InlineData("site-b.example.com\nx")]
    [InlineData("null")]
    public async Task UnusableSite_ResolvesNothing_NeverTheHostsExercise(string site)
    {
        (await ResolveAsync("/api/x", header: site)).Should().BeNull("a bad site name must not fall back to Host");
        (await ResolveAsync("/hubs/exercise", query: site)).Should().BeNull("the same holds for the live feed");
    }

    [Fact]
    public async Task RepeatedSite_ResolvesNothing_EvenWhenTheValuesAgree()
    {
        (await ResolveAsync("/api/x", header: new StringValues([SiteB, SiteB]))).Should().BeNull();
        (await ResolveAsync("/hubs/exercise", query: new StringValues([SiteB, SiteB]))).Should().BeNull();
        (await ResolveAsync("/hubs/exercise", header: SiteB, query: SiteB)).Should().BeNull();
        (await ResolveAsync("/hubs/exercise", header: "", query: SiteB)).Should().BeNull();
    }

    [Theory]
    [InlineData("/hubs/exercise")]
    [InlineData("/hubs/exercise/negotiate")]
    [InlineData("/HUBS/exercise")]
    public async Task QueryParameter_IsHonoured_UnderHubs(string path)
        => (await ResolveAsync(path, query: SiteB)).Should().Be(ExerciseB);

    [Theory]
    [InlineData("/api/x")]
    [InlineData("/hubsomething")]
    public async Task QueryParameter_IsIgnored_Elsewhere(string path)
        => (await ResolveAsync(path, query: SiteB)).Should().Be(ExerciseOfApiHost);

    [Fact]
    public async Task ForwardedHost_IsStillIgnored()
    {
        var context = Request("/api/x", default, default);
        context.Request.Headers["X-Forwarded-Host"] = SiteB;

        (await ResolveAsync(context)).Should().Be(ExerciseOfApiHost);
    }

    [Theory]
    [InlineData(null)]
    [InlineData(SiteB)]
    public async Task Response_VariesByTheSite_SoNoCacheCrossesExercises(string? site)
    {
        var context = Request("/api/x", site is null ? default : new StringValues(site), default);
        await ResolveAsync(context);

        context.Response.Headers.Vary.ToString().Should().Contain(RequestedSite.HeaderName);
    }

    private static Task<Guid?> ResolveAsync(string path, StringValues header = default, StringValues query = default)
        => ResolveAsync(Request(path, header, query));

    private static async Task<Guid?> ResolveAsync(HttpContext context)
    {
        var scope = new ExerciseContext();
        var middleware = new ExerciseResolutionMiddleware(
            _ => Task.CompletedTask, NullLogger<ExerciseResolutionMiddleware>.Instance);

        await middleware.InvokeAsync(context, new MapResolver(), scope);

        context.GetHostResolvedExerciseId().Should().Be(scope.CurrentExerciseId, "the scope and the stash always agree");
        return scope.CurrentExerciseId;
    }

    private static DefaultHttpContext Request(string path, StringValues header, StringValues query)
    {
        var context = new DefaultHttpContext();
        context.Request.Host = new HostString(ApiHost);
        context.Request.Path = path;
        if (header.Count > 0)
        {
            context.Request.Headers[RequestedSite.HeaderName] = header;
        }

        if (query.Count > 0)
        {
            context.Request.Query = new QueryCollection(
                new System.Collections.Generic.Dictionary<string, StringValues> { [RequestedSite.QueryParameterName] = query });
        }

        return context;
    }

    private sealed class MapResolver : IHostExerciseResolver
    {
        public Task<Guid?> ResolveExerciseIdAsync(string? rawHost, CancellationToken cancellationToken)
            => Task.FromResult<Guid?>(
                !ExerciseHostName.TryNormalize(rawHost, out var host) ? null
                : host == ApiHost ? ExerciseOfApiHost
                : host == SiteB ? ExerciseB
                : null);
    }
}

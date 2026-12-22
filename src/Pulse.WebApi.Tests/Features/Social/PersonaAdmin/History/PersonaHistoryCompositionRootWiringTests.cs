namespace Pulse.WebApi.Tests.Features.Social.PersonaAdmin.History;

using System;
using System.Linq;
using FluentAssertions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Social;
using Pulse.WebApi.Features.Social.PersonaAdmin.History;
using Xunit;

/// <summary>
/// Persona-management 04 (#56), Docker-free: the real <c>Program</c> maps the three history routes and the participant
/// timeline exactly once (through the existing persona registrations, no <c>Program.cs</c> line), the generate route
/// carries its rate-limit policy, and every service they need resolves.
/// </summary>
public sealed class PersonaHistoryCompositionRootWiringTests
{
    [Theory]
    [InlineData("POST", PersonaHistoryEndpoints.HistoryRoute)]
    [InlineData("GET", PersonaHistoryEndpoints.HistoryRoute)]
    [InlineData("DELETE", PersonaHistoryEndpoints.HistoryPostRoute)]
    [InlineData("POST", PersonaHistoryEndpoints.GenerateRoute)]
    [InlineData("GET", PersonaEndpoints.PersonaPostsRoute)]
    public void ProgramCs_MapsEachRouteExactlyOnce(string method, string pattern)
    {
        using var factory = new WiringProbeFactory();

        Matching(factory, method, pattern).Should().HaveCount(1, $"{method} {pattern} must be mapped exactly once");
    }

    [Fact]
    public void TheGenerateRoute_RequiresTheGenerateRateLimitPolicy()
    {
        using var factory = new WiringProbeFactory();

        var endpoint = Matching(factory, "POST", PersonaHistoryEndpoints.GenerateRoute).Single();
        endpoint.Metadata.GetMetadata<EnableRateLimitingAttribute>()?.PolicyName
            .Should().Be(PersonaHistoryGenerateRateLimiterPolicy.PolicyName);
    }

    [Fact]
    public void ProgramCs_ResolvesTheHistoryServices()
    {
        using var factory = new WiringProbeFactory();
        using var scope = factory.Services.CreateScope();

        scope.ServiceProvider.GetRequiredService<PersonaHistoryService>().Should().NotBeNull();
        scope.ServiceProvider.GetRequiredService<PersonaHistoryDraftService>().Should().NotBeNull();
        scope.ServiceProvider.GetRequiredService<GenerateStage>().Should().NotBeNull("generation is set up in the host (Fake)");
        scope.ServiceProvider.GetRequiredService<PostReadService>().Should().NotBeNull();
    }

    private static RouteEndpoint[] Matching(WebApplicationFactory<Program> factory, string method, string pattern) =>
        factory.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .Where(endpoint =>
                string.Equals(endpoint.RoutePattern.RawText, pattern, StringComparison.OrdinalIgnoreCase)
                && (endpoint.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods.Contains(method) ?? false))
            .ToArray();

    private sealed class WiringProbeFactory : WebApplicationFactory<Program>
    {
        private const string ConnectionStringEnvVar = "ConnectionStrings__DefaultConnection";
        private const string DummyConnectionString = "Server=nonexistent;Database=pulse;Trusted_Connection=False;Connect Timeout=1;";

        public WiringProbeFactory() => Environment.SetEnvironmentVariable(ConnectionStringEnvVar, DummyConnectionString);

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            Environment.SetEnvironmentVariable(ConnectionStringEnvVar, null);
        }
    }
}

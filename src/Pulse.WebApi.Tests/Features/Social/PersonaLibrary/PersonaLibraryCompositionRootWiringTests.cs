namespace Pulse.WebApi.Tests.Features.Social.PersonaLibrary;

using System;
using System.Linq;
using FluentAssertions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Pulse.WebApi.Features.Social.PersonaLibrary;
using Pulse.WebApi.Tests.Features.Identity.RoleMatrix;
using Xunit;

/// <summary>
/// Composition-root guard for persona-management 01 (#53): the library and persona archive routes are reached from the
/// EXISTING <c>AddPersonaAdmin</c> / <c>MapPersonaAdminEndpoints</c> lines of <c>Program.cs</c> (no new wiring), each is
/// mapped exactly once, its services resolve from the real container, and every new mutating route carries an explicit
/// §8.2 role-matrix row. Docker-free: building the host needs no database.
/// </summary>
public sealed class PersonaLibraryCompositionRootWiringTests
{
    private static readonly (string Method, string Route)[] NewRoutes =
    [
        ("GET", PersonaLibraryEndpoints.TemplatesRoute),
        ("POST", PersonaLibraryEndpoints.TemplatesRoute),
        ("PATCH", PersonaLibraryEndpoints.TemplateRoute),
        ("POST", PersonaLibraryEndpoints.CloneRoute),
        ("POST", PersonaLibraryEndpoints.ArchiveRoute),
        ("POST", PersonaLibraryEndpoints.RestoreRoute),
        ("POST", PersonaAdminEndpoints.ArchiveRoute),
        ("POST", PersonaAdminEndpoints.RestoreRoute),
        ("POST", PersonaAdminEndpoints.SaveToLibraryRoute),
    ];

    [Fact]
    public void ProgramCs_MapsEveryNewRouteExactlyOnce_WithAMatrixRow_AndResolvesTheServices()
    {
        using var factory = new WiringProbeFactory();
        var endpoints = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>().ToList();

        foreach (var (method, route) in NewRoutes)
        {
            endpoints.Count(endpoint =>
                    string.Equals(endpoint.RoutePattern.RawText, route, StringComparison.OrdinalIgnoreCase)
                    && (endpoint.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods.Contains(method) ?? false))
                .Should().Be(1, "{0} {1} must be mapped exactly once", method, route);

            if (method != "GET")
            {
                RoleMatrixTests.Matrix.Should().ContainKey($"{method} {route}", "every mutating route needs an explicit §8.2 matrix row");
            }
        }

        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<PersonaTemplateService>().Should().NotBeNull();
        scope.ServiceProvider.GetRequiredService<PersonaLibraryAccess>().Should().NotBeNull();
        scope.ServiceProvider.GetRequiredService<PersonaLifecycleService>().Should().NotBeNull();
    }

    /// <summary>Boots the real <c>Program</c> host with a never-connecting connection string, enough to enumerate endpoints.</summary>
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

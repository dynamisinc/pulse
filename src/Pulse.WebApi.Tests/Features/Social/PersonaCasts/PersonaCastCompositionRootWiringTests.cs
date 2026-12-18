namespace Pulse.WebApi.Tests.Features.Social.PersonaCasts;

using System;
using System.Linq;
using FluentAssertions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Social.PersonaCasts;
using Pulse.WebApi.Tests.Features.Identity.RoleMatrix;
using Xunit;

/// <summary>
/// Composition-root and model guard for persona-management 02 (#54): the cast and seed routes are reached from the
/// EXISTING <c>AddPersonaAdmin</c> / <c>MapPersonaAdminEndpoints</c> lines (no new Program.cs wiring), each is mapped
/// exactly once, every mutating one has a §8.2 matrix row, the services resolve, and <see cref="PersonaCast"/> carries the
/// central tenant filter. Docker-free.
/// </summary>
public sealed class PersonaCastCompositionRootWiringTests
{
    private static readonly (string Method, string Route)[] NewRoutes =
    [
        ("GET", PersonaCastEndpoints.CastsRoute),
        ("GET", PersonaCastEndpoints.CastRoute),
        ("POST", PersonaCastEndpoints.CastsRoute),
        ("PATCH", PersonaCastEndpoints.CastRoute),
        ("POST", PersonaCastEndpoints.ArchiveRoute),
        ("POST", PersonaCastEndpoints.RestoreRoute),
        ("POST", PersonaCastEndpoints.SeedCastRoute),
    ];

    [Fact]
    public void ProgramCs_MapsEveryCastRouteExactlyOnce_WithAMatrixRow_AndResolvesTheServices()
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
        scope.ServiceProvider.GetRequiredService<PersonaCastService>().Should().NotBeNull();
        scope.ServiceProvider.GetRequiredService<PersonaCastSeedService>().Should().NotBeNull();
    }

    [Fact]
    public void PersonaCast_HasTheTenantFilter_AndItsMembersRestrictFromTheCastAndTheTemplate()
    {
        var options = new DbContextOptionsBuilder<PulseDbContext>()
            .UseSqlServer("Server=nonexistent;Database=pulse;Trusted_Connection=False;")
            .Options;
        using var context = new PulseDbContext(options);

        var cast = context.Model.FindEntityType(typeof(PersonaCast))!;
        cast.FindDeclaredQueryFilter(PulseDbContext.OrganizationScopeFilterKey).Should().NotBeNull(
            "a cast is IOrganizationScoped, so the central tenant filter covers it (COR-010)");
        cast.FindDeclaredQueryFilter(null).Should().BeNull("a cast is shared across the organization's runs, not one exercise");
        cast.GetIndexes().Should().Contain(index => index.IsUnique
            && index.Properties.Select(p => p.Name).SequenceEqual(new[] { "OrganizationId", "Name" }));

        var member = context.Model.FindEntityType(typeof(PersonaCastMember))!;
        member.FindPrimaryKey()!.Properties.Select(p => p.Name).Should().Equal("CastId", "PersonaTemplateId");
        member.GetForeignKeys().Single(fk => fk.PrincipalEntityType.ClrType == typeof(PersonaCast))
            .DeleteBehavior.Should().Be(DeleteBehavior.Restrict, "the house rule: no cascade path (XC-010)");
        member.GetForeignKeys().Single(fk => fk.PrincipalEntityType.ClrType == typeof(PersonaTemplate))
            .DeleteBehavior.Should().Be(DeleteBehavior.Restrict);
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

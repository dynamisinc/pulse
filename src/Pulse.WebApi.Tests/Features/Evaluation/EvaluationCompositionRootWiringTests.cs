namespace Pulse.WebApi.Tests.Features.Evaluation;

using System;
using System.Linq;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Features.Evaluation;
using Xunit;

/// <summary>
/// Evaluation-timeline story 05, composition-root guard (plain <see cref="FactAttribute"/>, no Docker): boots the REAL
/// <c>Program</c> host with no override and asserts <c>Program.cs</c> maps the timeline route exactly once (GET only) and
/// registers its service. Only this host shows a missing <c>AddEvaluation()</c> / <c>MapEvaluation()</c> line.
/// </summary>
public sealed class EvaluationCompositionRootWiringTests
{
    [Fact]
    public void ProgramCs_MapsTheTimelineRouteOnce_GetOnly_AndRegistersTheService()
    {
        using var factory = new WiringProbeFactory();

        var endpoints = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .Where(endpoint => string.Equals(endpoint.RoutePattern.RawText, EvaluationEndpoints.TimelineRoute, StringComparison.OrdinalIgnoreCase))
            .ToList();

        endpoints.Should().ContainSingle("MapEvaluation() is wired into Program.cs exactly once");
        endpoints[0].Metadata.GetMetadata<HttpMethodMetadata>()!.HttpMethods.Should().Equal(["GET"], "the timeline is read-only");

        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetService<TimelineService>().Should().NotBeNull("AddEvaluation() registers the read model");
    }

    [Fact]
    public void ProgramCs_MapsTheNotesRouteOnce_PostOnly_AndRegistersTheWriter()
    {
        // evaluator-tools story 02: the note write rides MapEvaluation() / AddEvaluation(); no Program.cs line of its own.
        using var factory = new WiringProbeFactory();

        var endpoints = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .Where(endpoint => string.Equals(endpoint.RoutePattern.RawText, EvaluationEndpoints.NotesRoute, StringComparison.OrdinalIgnoreCase))
            .ToList();

        endpoints.Should().ContainSingle("the note route is mapped exactly once");
        endpoints[0].Metadata.GetMetadata<HttpMethodMetadata>()!.HttpMethods.Should().Equal(["POST"], "notes are written, never updated or deleted");
        endpoints[0].Metadata.GetMetadata<IRequestSizeLimitMetadata>()!.MaxRequestBodySize.Should().Be(
            EvaluationEndpoints.MaxNoteRequestBodyBytes, "the note route bounds its body at 16 KiB (larger is a 413)");

        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetService<EvaluatorNoteService>().Should().NotBeNull("AddEvaluation() registers the note writer");
    }

    /// <summary>The real <c>Program</c> host with a dummy, never-connecting connection string, so it merely builds.</summary>
    private sealed class WiringProbeFactory : WebApplicationFactory<Program>
    {
        private const string ConnectionStringEnvVar = "ConnectionStrings__DefaultConnection";
        private const string DummyConnectionString =
            "Server=nonexistent;Database=pulse;Trusted_Connection=False;Connect Timeout=1;";

        public WiringProbeFactory() => Environment.SetEnvironmentVariable(ConnectionStringEnvVar, DummyConnectionString);

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            Environment.SetEnvironmentVariable(ConnectionStringEnvVar, null);
        }
    }
}

namespace Pulse.WebApi.Tests.Features.Identity.SharedAccess;

using System;
using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Identity.SharedAccess;
using Xunit;

/// <summary>
/// #661 S1: EVERY participant write route carries the held-world refusal (<c>RefuseWhenWritesPaused()</c>, #379),
/// and (Gate-1 W-4) is covered by the lifecycle gate, which is what refuses it after EndEx.
/// The route set comes from the live <see cref="EndpointDataSource"/> of the REAL <c>Program</c> host, so a
/// participant write mapped tomorrow is caught the day it is mapped, with nobody writing a test for it.
/// </summary>
/// <remarks>
/// <para>
/// <b>How it sees a filter.</b> Endpoint filters are folded into the request delegate and are invisible on a built
/// endpoint, so <c>RefuseWhenWritesPaused()</c> also stamps <see cref="ParticipantWritePauseMetadata"/>. This suite
/// reads that marker.
/// </para>
/// <para>
/// <b>The only hand-maintained artifact is the exemption list</b> (<see cref="NotParticipantWritePrefixes"/>): route
/// prefixes that are staff, auth, ops or telemetry surfaces, none of which a participant writes the fiction through.
/// Every OTHER mutating endpoint (any verb but GET/HEAD/OPTIONS) must carry the marker. Adding a prefix here is a
/// reviewed decision that a whole surface is not participant-world.
/// </para>
/// <para>
/// Docker-free: the host is built against an unreachable connection string; building the endpoint data source never
/// opens a connection.
/// </para>
/// </remarks>
public sealed class ParticipantWriteRouteCoverageTests
{
    /// <summary>
    /// Route prefixes (segment-matched against the route pattern's raw text) that are NOT participant-world writes.
    /// </summary>
    private static readonly string[] NotParticipantWritePrefixes =
    [
        // Sign-in / session lifecycle (the pre-auth allowlist and its neighbours).
        "/api/auth",

        // The staff consoles and staff-only authoring/conduct surfaces.
        "/api/staff",
        "/api/engine",
        "/api/steering",
        "/api/injects",
        "/api/org",

        // #529: what Cadence calls with an exercise's key. It acts as the controller who made the key, through the same
        // queue service as /api/injects, which refuses to fire into a frozen world itself. No participant can hold a key.
        "/api/integrations/cadence",

        // December channels staff authoring, every write controllerOnly: the outlet registry (F03), the alert source's
        // raise/clear (F10) and the weather zone registry. Participants READ these channels; nothing here is a
        // participant write. Deliberately /api/weather/zones, not /api/weather, so a future participant weather write
        // is still swept.
        "/api/outlets",
        "/api/alerts",
        "/api/weather/zones",

        // Weather story 05: the issue-update helper drafts a staff follow-up product (staff filter + controllerOnly;
        // weather is staff-authored only, D4-011 #9). Deliberately /api/weather/products, not /api/weather.
        "/api/weather/products",

        // Weather story 15: the scripted-storm sample seed (staff filter + controllerOnly); staff authoring, not a participant write.
        "/api/weather/seed-sample-timeline",

        // Staff content authoring (channels-foundation 07, every write controllerOnly) and the portal resources shelf
        // (exercise-portal 04, writes behind the staff filter + PlannerOrController; its GETs are the participant reads).
        "/api/content-items",
        "/api/portal/resources",

        // Portal config (exercise-portal 03): the PUT is behind the staff filter + PlannerOrController, so it is a staff
        // write; participants only GET /api/portal. Deliberately /api/portal/config, not /api/portal, so a future
        // participant portal write is still swept.
        "/api/portal/config",

        // Portal starter pack (exercise-portal 21): POST /api/portal/filler/seed is behind the staff filter +
        // PlannerOrController, a staff action. Deliberately /api/portal/filler, not /api/portal.
        "/api/portal/filler",

        // Press-room story 06: the approval settings (PressStaffFilter, controller only; a participant session is 403). Only
        // the settings route: approve / return are participant writes and carry the marker. Deliberately /api/press/settings,
        // not /api/press, so every press participant write is still swept.
        "/api/press/settings",

        // Evaluator-tools story 02: an evaluator's note. EvaluatorNoteWriterRoleFilter admits only an evaluator enrolled
        // on the exercise; participant, PIO and shared read-only sessions are 403 (EvaluatorNoteRoleSqlTests, RoleMatrix).
        // Staff observation, not the fiction: notes must work while the world is frozen, and the lifecycle gate exempts
        // staff anyway. Deliberately /api/evaluation/notes, not /api/evaluation, so a future write is still swept.
        "/api/evaluation/notes",

        // Operator bootstrap / seeding (ops-key gated).
        "/api/ops",

        // Client telemetry ingest (XC-004 instrumentation, not the fiction).
        "/api/telemetry",

        // SignalR negotiate (the hub's own transport; live pushes are gated on the send side, #375).
        "/hubs",

        // Liveness / readiness probes (declared with no method constraint).
        "/health",
    ];

    /// <summary>
    /// The participant write routes #379 named, which the sweep must reach (a coverage guard, not an exemption).
    /// </summary>
    private static readonly string[] KnownParticipantWrites =
    [
        "POST /api/posts",
        "PATCH /api/posts/{postId:guid}",
        "PUT /api/posts/{postId:guid}/reactions/{kind}",
        "DELETE /api/posts/{postId:guid}/reactions/{kind}",
        "POST /api/personas/{personaId:guid}/follow",
        "DELETE /api/personas/{personaId:guid}/follow",
        "POST /api/media",
        "POST /api/dms/messages",
        "POST /api/dms/conversations/{conversationId:guid}/read",
    ];

    [Fact]
    public void EveryParticipantWriteRoute_CarriesTheHeldWorldRefusal()
    {
        using var factory = new RouteTableFactory();

        var writes = ParticipantWrites(factory).ToList();

        writes.Select(write => write.Key).Should().Contain(
            KnownParticipantWrites,
            "the sweep must reach every participant write #379 guarded — otherwise a green result proves nothing");

        writes.Where(write => !write.Guarded).Select(write => write.Key).Should().BeEmpty(
            "#661 S1: a participant write route without RefuseWhenWritesPaused() lets a participant author into a "
            + "paused or frozen world. Add .RefuseWhenWritesPaused() to it, or, if the route is genuinely not a "
            + "participant-world write, add its surface to NotParticipantWritePrefixes in review");
    }

    /// <summary>
    /// Gate-1 W-4: the pause marker is not enough. The ended, read-only review refuses writes in <c>completed</c> ONLY
    /// through the lifecycle gate (<c>ExerciseLifecycleGatingMiddleware</c>), which matches by path prefix. So every
    /// participant write route must ALSO sit under a gated prefix, or it would stay writable after EndEx (and in
    /// build / archived).
    /// </summary>
    [Fact]
    public void EveryParticipantWriteRoute_IsCoveredByTheLifecycleGate()
    {
        using var factory = new RouteTableFactory();

        var writes = ParticipantWrites(factory).ToList();

        writes.Select(write => write.Key).Should().Contain(
            KnownParticipantWrites,
            "the sweep must reach every known participant write, or a green result proves nothing");

        writes
            .Where(write => !ExerciseLifecycleGatedRoutes.IsGated(new PathString(write.Path)))
            .Select(write => write.Key)
            .Should().BeEmpty(
                "a participant write route outside ExerciseLifecycleGatedRoutes.Paths is not refused by the lifecycle "
                + "gate, so it stays writable in completed (the ended review), build and archived. Add its prefix to "
                + "ExerciseLifecycleGatedRoutes.Paths, or, if it is not a participant-world write, add its surface to "
                + "NotParticipantWritePrefixes in review");
    }

    [Fact]
    public void TheMarker_IsStampedOnlyAlongsideTheFilter_NeverOnAReadRoute()
    {
        using var factory = new RouteTableFactory();

        var markedReads = Endpoints(factory)
            .Where(endpoint => endpoint.Metadata.GetMetadata<ParticipantWritePauseMetadata>() is not null)
            .SelectMany(endpoint => Methods(endpoint).Select(method => (Method: method, endpoint.RoutePattern.RawText)))
            .Where(pair => pair.Method is "GET" or "HEAD")
            .Select(pair => $"{pair.Method} {pair.RawText}");

        markedReads.Should().BeEmpty("the held-world refusal is a write gate; a read carrying it would 409 a reader");
    }

    private static IEnumerable<RouteEndpoint> Endpoints(RouteTableFactory factory) =>
        factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>();

    private static IEnumerable<string> Methods(RouteEndpoint endpoint) =>
        endpoint.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods ?? ["*"];

    private static IEnumerable<(string Key, string Path, bool Guarded)> ParticipantWrites(RouteTableFactory factory)
    {
        foreach (var endpoint in Endpoints(factory))
        {
            var raw = "/" + (endpoint.RoutePattern.RawText ?? string.Empty).TrimStart('/');
            if (NotParticipantWritePrefixes.Any(prefix => IsUnder(raw, prefix)))
            {
                continue;
            }

            var guarded = endpoint.Metadata.GetMetadata<ParticipantWritePauseMetadata>() is not null;
            foreach (var method in Methods(endpoint))
            {
                if (method is "GET" or "HEAD" or "OPTIONS")
                {
                    continue;
                }

                yield return ($"{method} {raw}", raw, guarded);
            }
        }
    }

    private static bool IsUnder(string route, string prefix) =>
        route.Equals(prefix, StringComparison.OrdinalIgnoreCase)
        || route.StartsWith(prefix + "/", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// The real <c>Program</c> host, pointed at an unreachable database (the route table needs none).
    /// </summary>
    private sealed class RouteTableFactory : WebApplicationFactory<Program>
    {
        private const string ConnectionStringEnvVar = "ConnectionStrings__DefaultConnection";

        public RouteTableFactory() => Environment.SetEnvironmentVariable(
            ConnectionStringEnvVar,
            "Server=nonexistent;Database=pulse;Trusted_Connection=False;Connect Timeout=1;");

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            Environment.SetEnvironmentVariable(ConnectionStringEnvVar, null);
        }
    }
}

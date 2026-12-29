namespace Pulse.WebApi.Tests.Features.DirectMessages;

using System;
using System.Linq;
using System.Reflection;
using System.Text.Json.Serialization;
using FluentAssertions;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Features.DirectMessages;
using Pulse.WebApi.Features.DirectMessages.Staff;
using Pulse.WebApi.Features.Identity.RoleMatrix;
using Pulse.WebApi.Features.Identity.SharedAccess;
using Xunit;

/// <summary>
/// direct-messages/02 and 03: the staff-route checks that need no database (route table, metadata, DTO shapes, the role
/// set), kept out of the SQL collection so they run on every machine.
/// </summary>
public sealed class DmStaffModelTests
{
    private const string UnusedConnection = "Server=nonexistent;Database=pulse;Trusted_Connection=False;Connect Timeout=1;";

    [Fact]
    public void StaffRoutes_AreMapped_AndTheSendIsRateLimitedAndCapped_ButNeverPauseHeld()
    {
        using var host = new DmTestHost(UnusedConnection);
        var endpoints = host.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
            .Where(e => e.RoutePattern.RawText!.StartsWith("/api/staff/dms", StringComparison.Ordinal))
            .ToList();

        endpoints.Select(e => $"{e.Metadata.GetMetadata<HttpMethodMetadata>()!.HttpMethods.Single()} {e.RoutePattern.RawText}")
            .Should().BeEquivalentTo(
            [
                "POST /api/staff/dms/messages",
                "GET /api/staff/dms/conversations",
                "GET /api/staff/dms/conversations/{conversationId:guid}/messages",
            ]);

        var send = endpoints.Single(e => e.RoutePattern.RawText == "/api/staff/dms/messages");
        send.Metadata.GetMetadata<EnableRateLimitingAttribute>()!.PolicyName.Should().Be(
            DmRateLimiterPolicy.PolicyName, "the same per-session buckets as the participant send");
        send.Metadata.GetMetadata<Microsoft.AspNetCore.Http.Metadata.IRequestSizeLimitMetadata>()!.MaxRequestBodySize
            .Should().Be(DmEndpoints.MaxRequestBodyBytes);

        endpoints.Should().OnlyContain(
            e => e.Metadata.GetMetadata<ParticipantWritePauseMetadata>() == null,
            "a controller may send and staff may read while the exercise is paused or frozen");
    }

    [Fact]
    public void ControllerOrEvaluator_AdmitsExactlyControllerAndEvaluator()
    {
        ExerciseRoleFilter.ControllerOrEvaluator.Admitted.Should().BeEquivalentTo(["controller", "evaluator"]);
        ExerciseRoleFilter.ControllerOrEvaluator.Admitted.Should().NotContain("planner", "planners do not see DMs (OD-4)");
    }

    [Fact]
    public void StaffDtos_AreSeparateTypes_AndPinEveryWireName()
    {
        var staffTypes = new[]
        {
            typeof(StaffDmMessageDto), typeof(StaffDmConversationPageDto), typeof(StaffDmConversationDto),
            typeof(StaffDmPersonaDto), typeof(StaffDmLastMessageDto),
        };
        foreach (var type in staffTypes)
        {
            type.Name.Should().StartWith("Staff", "staff DTOs are never the participant types (XC-002)");
            foreach (var property in type.GetProperties(BindingFlags.Public | BindingFlags.Instance))
            {
                property.GetCustomAttribute<JsonPropertyNameAttribute>().Should().NotBeNull(
                    "{0}.{1} pins its wire name explicitly", type.Name, property.Name);
            }
        }

        WireNames(typeof(StaffDmMessageDto)).Should().BeEquivalentTo(
            ["id", "conversationId", "sequence", "senderPersonaId", "body", "scenarioTime", "origin", "actingHumanId", "wallClockTime"]);
        WireNames(typeof(StaffDmConversationPageDto)).Should().BeEquivalentTo(["items", "nextBefore"]);
        WireNames(typeof(StaffDmConversationDto)).Should().BeEquivalentTo(["id", "personas", "lastMessage", "needsReply"]);
        WireNames(typeof(StaffDmPersonaDto)).Should().BeEquivalentTo(
            ["personaId", "handle", "displayName", "verified", "participantHeld"], "no avatar URL on the staff list");
        WireNames(typeof(StaffDmLastMessageDto)).Should().BeEquivalentTo(
            ["preview", "senderPersonaId", "origin", "scenarioTime", "wallClockTime"]);
    }

    [Fact]
    public void ListCursor_RoundTrips_AndRejectsGarbage()
    {
        var wallClock = new DateTimeOffset(2026, 12, 26, 15, 4, 5, TimeSpan.FromHours(-5)).AddTicks(1234567);
        var id = Guid.NewGuid();

        StaffDmReadService.TryParseCursor(StaffDmReadService.FormatCursor(wallClock, id), out var parsed).Should().BeTrue();
        parsed.WallClock.Should().Be(wallClock);
        parsed.Id.Should().Be(id);

        foreach (var garbage in new[] { string.Empty, ".", "abc.def", "-1." + id.ToString("N"), "123", "123." + id, "99999999999999999999." + id.ToString("N") })
        {
            StaffDmReadService.TryParseCursor(garbage, out _).Should().BeFalse("'{0}' is not a cursor", garbage);
        }
    }

    private static string[] WireNames(Type type) =>
        type.GetProperties().Select(p => p.GetCustomAttribute<JsonPropertyNameAttribute>()!.Name).ToArray();
}

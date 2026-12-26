namespace Pulse.WebApi.Tests.Features.DirectMessages;

using System;
using System.Linq;
using System.Reflection;
using System.Text.Json.Serialization;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Features.DirectMessages;
using Pulse.WebApi.Features.Identity.SharedAccess;
using Pulse.WebApi.Telemetry;
using Xunit;

/// <summary>
/// direct-messages/01: the checks that need no database (model, route metadata, configuration), kept out of the SQL
/// collection so they run on every machine. AC4 (the participant DTOs' wire shape), AC5 (rate limit and request cap on
/// both writes), AC6 (<c>dm</c> is server-owned), AC8 (the committed switch is off).
/// </summary>
public sealed class DmModelTests
{
    /// <summary>A connection string that is never opened: these hosts only build the model and the endpoint table.</summary>
    private const string UnusedConnection = "Server=nonexistent;Database=pulse;Trusted_Connection=False;Connect Timeout=1;";

    /// <summary>Wire names that must never appear on a participant DM response, at any depth.</summary>
    internal static readonly string[] ForbiddenFragments =
    [
        "origin", "actinghuman", "wallclock", "createdwallclock", "lastmessagewallclock", "account", "session", "principal",
        "exerciseid", "deletedat", "clientmessageid", "injectid", "role",
    ];

    private static readonly Type[] ParticipantDtoTypes =
    [
        typeof(ParticipantDmMessageDto),
        typeof(ParticipantDmConversationDto),
        typeof(ParticipantDmCounterpartDto),
        typeof(ParticipantDmLastMessageDto),
    ];

    [Fact]
    public void ParticipantDtoTypes_DeclareNoStaffOnlyField_AndPinEveryWireName()
    {
        foreach (var type in ParticipantDtoTypes)
        {
            foreach (var property in type.GetProperties(BindingFlags.Public | BindingFlags.Instance))
            {
                var wireName = property.GetCustomAttribute<JsonPropertyNameAttribute>()?.Name;
                wireName.Should().NotBeNull("{0}.{1} pins its wire name explicitly", type.Name, property.Name);
                ForbiddenFragments.Should().NotContain(
                    fragment => wireName!.Contains(fragment, StringComparison.OrdinalIgnoreCase)
                        || property.Name.Contains(fragment, StringComparison.OrdinalIgnoreCase),
                    "{0}.{1} would put a staff-only field on a participant response (XC-002)", type.Name, property.Name);
            }
        }

        typeof(ParticipantDmMessageDto).GetProperties().Select(p => p.GetCustomAttribute<JsonPropertyNameAttribute>()!.Name)
            .Should().BeEquivalentTo(["id", "conversationId", "sequence", "senderPersonaId", "fromSelf", "body", "scenarioTime"]);
        typeof(ParticipantDmConversationDto).GetProperties().Select(p => p.GetCustomAttribute<JsonPropertyNameAttribute>()!.Name)
            .Should().BeEquivalentTo(["id", "counterpart", "lastMessage", "unreadCount"]);
        typeof(ParticipantDmCounterpartDto).GetProperties().Select(p => p.GetCustomAttribute<JsonPropertyNameAttribute>()!.Name)
            .Should().BeEquivalentTo(["personaId", "handle", "displayName", "verified", "avatarUrl"]);
        typeof(ParticipantDmLastMessageDto).GetProperties().Select(p => p.GetCustomAttribute<JsonPropertyNameAttribute>()!.Name)
            .Should().BeEquivalentTo(["preview", "scenarioTime", "fromSelf"]);
    }

    [Fact]
    public void WriteRoutes_AreRateLimitedPerSession_AndRequestSizeCapped()
    {
        using var host = new DmTestHost(UnusedConnection);
        var endpoints = host.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>().ToList();
        var send = endpoints.Single(e => e.RoutePattern.RawText == "/api/dms/messages");
        var read = endpoints.Single(e => e.RoutePattern.RawText == "/api/dms/conversations/{conversationId:guid}/read");

        send.Metadata.GetMetadata<EnableRateLimitingAttribute>()!.PolicyName.Should().Be(DmRateLimiterPolicy.PolicyName);
        read.Metadata.GetMetadata<EnableRateLimitingAttribute>()!.PolicyName.Should().Be(
            DmRateLimiterPolicy.MarkReadPolicyName, "the read marker is rate limited too, in its own buckets");
        send.Metadata.GetMetadata<Microsoft.AspNetCore.Http.Metadata.IRequestSizeLimitMetadata>()!.MaxRequestBodySize
            .Should().Be(DmEndpoints.MaxRequestBodyBytes);
        read.Metadata.GetMetadata<Microsoft.AspNetCore.Http.Metadata.IRequestSizeLimitMetadata>()!.MaxRequestBodySize
            .Should().Be(DmEndpoints.MaxRequestBodyBytes);

        // Both writes carry the held-world refusal; the reads do not (they would 409 a reader).
        send.Metadata.GetMetadata<ParticipantWritePauseMetadata>().Should().NotBeNull();
        read.Metadata.GetMetadata<ParticipantWritePauseMetadata>().Should().NotBeNull();
        endpoints.Where(e => e.RoutePattern.RawText!.StartsWith("/api/dms", StringComparison.Ordinal)
                && e.Metadata.GetMetadata<HttpMethodMetadata>()!.HttpMethods.Contains("GET"))
            .Should().HaveCount(2).And.OnlyContain(e => e.Metadata.GetMetadata<ParticipantWritePauseMetadata>() == null);

        // The partition is the server-issued session id.
        var context = new DefaultHttpContext();
        DmRateLimiterPolicy.PartitionKeyFor(DmRateLimiterPolicy.PolicyName, context).Should().Be("dm-send:anonymous");
        DmRateLimiterPolicy.PartitionKeyFor(DmRateLimiterPolicy.MarkReadPolicyName, context).Should().Be(
            "dm-read:anonymous", "each policy keys its own buckets, independent of how the framework keys limiters");
    }

    [Fact]
    public void Dm_IsAServerOwnedTelemetryType()
    {
        ServerOwnedTelemetryEventTypes.Contains("dm").Should().BeTrue();
        ServerOwnedTelemetryEventTypes.Contains(" DM ").Should().BeTrue("matching ignores case and surrounding spaces");
        DmTelemetry.EventType.Should().Be("dm");
    }

    [Fact]
    public void TheCommittedDefault_IsOff()
    {
        // No override: the host reads the committed appsettings.json, where DMs ship dark (OD-6) until signed off.
        using var host = new DmTestHost(UnusedConnection, enabled: null);
        host.Services.GetRequiredService<IOptionsMonitor<DirectMessagesOptions>>().CurrentValue.Enabled.Should().BeFalse();
        host.Services.GetRequiredService<IConfiguration>()["DirectMessages:Enabled"].Should().BeEquivalentTo(
            "false", "the key is committed explicitly, not merely defaulted");
    }
}

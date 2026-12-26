namespace Pulse.WebApi.Features.DeviceCheck;

using System.Text.Json.Serialization;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.Identity;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>What the page sends: a value of its own making.</summary>
public sealed class DeviceCheckRequest
{
    /// <summary>Echoed back, so a page served by a web filter cannot pass for an answer.</summary>
    [JsonPropertyName("echo")]
    public string? Echo { get; init; }
}

/// <summary>The answer of the device check.</summary>
public sealed class DeviceCheckResponse
{
    /// <summary>The value that was sent.</summary>
    [JsonPropertyName("echo")]
    public required string Echo { get; init; }

    /// <summary>A test picture on the picture host, or null when that cannot be checked.</summary>
    [JsonPropertyName("imageUrl")]
    public string? ImageUrl { get; init; }
}

/// <summary>
/// The server side of the device check page (exercise-isolation story 09, COR-009): people open it before an exercise to learn
/// whether their device and network will work.
/// </summary>
/// <remarks>
/// Both routes are anonymous on purpose: the page is opened days before anyone has a sign-in. They read and store nothing about
/// the visitor or any exercise. The POST has the shape of a sign-in (a small JSON body to the API host) and sits under the
/// sign-in path, so a filter that blocks either stops it too, without using up a real sign-in route's limits or audit.
/// </remarks>
public static class DeviceCheckEndpoints
{
    /// <summary>The echo route.</summary>
    public const string Route = "/api/auth/device-check";

    /// <summary>The live-updates test hub.</summary>
    public const string HubRoute = "/hubs/device-check";

    /// <summary>The per-address limit: a whole office behind one address, a few tries each.</summary>
    public const string RateLimitPolicy = "device-check";

    private const int PermitPerMinute = 200;
    private const int MaxEchoLength = 64;

    /// <summary>Registers the device check. Needs <c>AddMedia()</c> for the picture check.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection.</returns>
    public static IServiceCollection AddDeviceCheck(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.TryAddSingleton<DeviceCheckImage>();
        services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            options.AddPolicy(RateLimitPolicy, httpContext => RateLimitPartition.GetFixedWindowLimiter(
                partitionKey: httpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown",
                factory: _ => new FixedWindowRateLimiterOptions
                {
                    PermitLimit = PermitPerMinute,
                    Window = TimeSpan.FromMinutes(1),
                    QueueLimit = 0,
                }));
        });

        return services;
    }

    /// <summary>Maps the echo route and the test hub.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same builder.</returns>
    public static IEndpointRouteBuilder MapDeviceCheck(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        endpoints.MapPost(Route, CheckAsync)
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .RequireRateLimiting(RateLimitPolicy)
            .WithLoginBodyLimit()
            .AllowAnonymousPreAuth();

        endpoints.MapHub<DeviceCheckHub>(HubRoute, options =>
            {
                options.ApplicationMaxBufferSize = 4096;
                options.TransportMaxBufferSize = 4096;
            })
            .AllowAnonymousPreAuth();

        return endpoints;
    }

    private static async Task<IResult> CheckAsync(
        DeviceCheckRequest request, DeviceCheckImage image, CancellationToken cancellationToken)
    {
        if (request.Echo is not { Length: > 0 and <= MaxEchoLength } echo)
        {
            return Results.BadRequest($"echo must be 1 to {MaxEchoLength} characters.");
        }

        return Results.Ok(new DeviceCheckResponse { Echo = echo, ImageUrl = await image.GetUrlAsync(cancellationToken) });
    }
}

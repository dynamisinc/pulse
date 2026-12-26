namespace Pulse.WebApi.Features.Identity.GroupLink;

using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Identity.Accounts;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.LinkCards;
using Pulse.WebApi.Features.Identity.Roster;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>
/// The group link's HTTP surface (easy-login/15): the staff routes under <c>/api/staff/group-link</c> and the anonymous
/// <c>POST /api/auth/guest</c>.
/// </summary>
/// <remarks>
/// <b>The guest route's answers.</b> <c>200</c> with exactly the <c>/api/auth/login</c> envelope. <c>401</c> with no
/// body for a link this exercise does not know. <c>409</c> ProblemDetails with a <c>code</c> for a known link that admits
/// nobody now, or a name that is taken. <c>400</c> with <c>code: name-invalid</c> for a name that breaks a rule. The
/// token travels in the body and nothing here logs.
/// </remarks>
public static class GroupLinkEndpoints
{
    /// <summary>The staff route.</summary>
    public const string StaffRoute = "/api/staff/group-link";

    /// <summary>The staff route that gives the link a new token.</summary>
    public const string ReplaceRoute = "/api/staff/group-link/replace";

    /// <summary>The anonymous join.</summary>
    public const string GuestRoute = "/api/auth/guest";

    /// <summary>The rate-limit policy on <see cref="GuestRoute"/>.</summary>
    public const string GuestRateLimitPolicy = "easy-login-guest";

    /// <summary>The words a guest sees when the name is somebody's already.</summary>
    public const string NameTakenMessage = "That name is taken. Try adding an initial.";

    /// <summary>Registers the slice. Idempotent, as <c>AddDayWord()</c> is and for the same reason.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection, for chaining.</returns>
    public static IServiceCollection AddGroupLink(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        if (services.Any(descriptor => descriptor.ServiceType == typeof(GroupLinkRegistrationMarker)))
        {
            return services;
        }

        services.AddSingleton<GroupLinkRegistrationMarker>();
        services.AddEasyLoginFoundation();
        services.AddRoster();
        services.TryAddSingleton<QrSvgRenderer>();
        services.TryAddScoped<GroupLinkStaffService>();
        services.TryAddScoped<GuestJoinService>();

        // Sized for a whole meeting behind one address, not against guessing: the token is 128 random bits. What a
        // leaked link can create is bounded by the link's own limit.
        services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            options.AddPolicy(GuestRateLimitPolicy, httpContext =>
            {
                var permit = httpContext.RequestServices.GetRequiredService<IOptions<EasyLoginOptions>>().Value.GuestJoinPermitPerMinute;

                return RateLimitPartition.GetFixedWindowLimiter(
                    partitionKey: httpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown",
                    factory: _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = permit,
                        Window = TimeSpan.FromMinutes(1),
                        QueueLimit = 0,
                    });
            });
        });

        return services;
    }

    /// <summary>Maps the staff routes and the guest route.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same builder, for chaining.</returns>
    public static IEndpointRouteBuilder MapGroupLinkEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        endpoints.MapGet(StaffRoute, async (GroupLinkStaffService service, CancellationToken cancellationToken) =>
            ToResult(await service.GetAsync(cancellationToken))).WithStaffGate();
        endpoints.MapPost(StaffRoute, async (GroupLinkStaffService service, CancellationToken cancellationToken) =>
            ToResult(await service.CreateAsync(cancellationToken))).WithStaffGate();
        endpoints.MapPut(StaffRoute, async (
            [FromBody] GroupLinkUpdateBody? body, GroupLinkStaffService service, CancellationToken cancellationToken) =>
            ToResult(await service.UpdateAsync(body, cancellationToken))).WithStaffGate();
        endpoints.MapPost(ReplaceRoute, async (GroupLinkStaffService service, CancellationToken cancellationToken) =>
            ToResult(await service.ReplaceAsync(cancellationToken))).WithStaffGate();

        // PRE-AUTH (PreAuthAllowlist): it ESTABLISHES the session. It is also the one anonymous route that creates an
        // account (an exception to COR-011), so it is off unless GroupLinkEnabled and bounded by the link's limit.
        endpoints.MapPost(GuestRoute, JoinAsync)
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .RequireRateLimiting(GuestRateLimitPolicy)
            .WithLoginBodyLimit()
            .AllowAnonymousPreAuth();

        return endpoints;
    }

    private static RouteHandlerBuilder WithStaffGate(this RouteHandlerBuilder builder) =>
        builder
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>()
            .AddEndpointFilter<RosterStaffRoleFilter>();

    private static IResult ToResult(GroupLinkResult result) => result.Outcome switch
    {
        GroupLinkOutcome.Ok when result.Status is { } status => Results.Ok(status),
        GroupLinkOutcome.Invalid => Results.Problem(detail: result.Error, statusCode: StatusCodes.Status400BadRequest),
        GroupLinkOutcome.NotFound => Results.NotFound(),
        GroupLinkOutcome.Forbidden => Results.StatusCode(StatusCodes.Status403Forbidden),
        GroupLinkOutcome.Unauthorized => Results.Unauthorized(),
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };

    private static async Task<IResult> JoinAsync(
        [FromBody] GuestJoinRequestBody? request,
        [FromServices] GuestJoinService service,
        CancellationToken cancellationToken)
    {
        var result = await service.JoinAsync(request, cancellationToken);

        return result.Outcome switch
        {
            GuestJoinOutcome.SignedIn when result.Issued is { } issued => Results.Ok(ParticipantLoginResponseDto.From(issued)),
            GuestJoinOutcome.TokenMissing => Results.Problem(
                detail: "token is required.", statusCode: StatusCodes.Status400BadRequest),
            GuestJoinOutcome.NameInvalid => Refusal(StatusCodes.Status400BadRequest, "name-invalid", result.NameError),
            GuestJoinOutcome.NameTaken => Refusal(StatusCodes.Status409Conflict, "name-taken", NameTakenMessage),
            GuestJoinOutcome.LinkClosed => Refusal(
                StatusCodes.Status409Conflict, "link-closed", "This link is closed to new guests. Ask your host to open it."),
            GuestJoinOutcome.LinkFull => Refusal(
                StatusCodes.Status409Conflict, "link-full", "Every place on this link is taken. Ask your host to raise the limit."),
            GuestJoinOutcome.LinkExpired => Refusal(
                StatusCodes.Status409Conflict, "link-expired", "This link has expired. Ask your host for a new one."),
            GuestJoinOutcome.ExerciseNotOpen => Refusal(
                StatusCodes.Status409Conflict, "exercise-not-open", "This session isn't open yet. Try again when your host says so."),
            GuestJoinOutcome.ExerciseEnded => Refusal(
                StatusCodes.Status409Conflict, "exercise-ended", "This session has ended, so nobody new can join."),
            GuestJoinOutcome.LinkNotRecognized => Results.Unauthorized(),

            // Unreachable: a signed-in result always carries a session. Fail closed.
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    private static IResult Refusal(int statusCode, string code, string? detail) =>
        Results.Problem(
            detail: detail, statusCode: statusCode, extensions: new Dictionary<string, object?> { ["code"] = code });
}

/// <summary>Registered once by <see cref="GroupLinkEndpoints.AddGroupLink"/> so a repeat call is a no-op.</summary>
internal sealed class GroupLinkRegistrationMarker
{
}

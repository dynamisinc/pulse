namespace Pulse.WebApi.Features.Identity.Credentials;

using System.Collections.Generic;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Routing;
using System.Threading.RateLimiting;
using Microsoft.Extensions.Configuration;
using Pulse.WebApi.Features.Identity.RateLimits;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Features.Identity.Accounts;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Realtime;

/// <summary>
/// The credential slice's composition (identity-auth-roles/21): <see cref="AddCredentials"/> registers its services and
/// <see cref="MapCredentialEndpoints"/> maps its four routes. Program.cs calls each once (orchestrator-owned). The two
/// participant credential routes under <c>/api/staff/roster/{id}</c> (<see cref="ParticipantCredentialAdminService"/>) are
/// mapped in the easy-login roster group (<c>ParticipantAccessEndpoints</c>), but their services are registered HERE.
/// </summary>
/// <remarks>
/// <para>
/// <b><c>POST /api/auth/password/reset</c> — PRE-AUTH</b> (on <see cref="PreAuthAllowlist"/>): the person has no session
/// to present. Behind its OWN per-IP fixed-window limiter, <see cref="PasswordResetRateLimitPolicy"/> (NFR-009; its own
/// partition, so reset attempts and sign-in attempts do not spend each other's budget), and the login body limit;
/// <c>Cache-Control: no-store</c>.
/// <c>204</c> on a reset; <c>200 {"next":"sign-in"|"awaiting-assignment","orgSlug":"…","email":"…"}</c> on an invite
/// (#575b, <see cref="InviteLanding"/>); <c>400 {"error":"invalid-token"}</c> for any bad / expired / used token (uniform);
/// <c>400 {"error":"&lt;policy-code&gt;"}</c> for a <see cref="PasswordPolicy"/> refusal.
/// </para>
/// <para>
/// <b><c>POST /api/org/people/{personId}/password-reset</c> — org admin only</b>
/// (<see cref="OrgAdminAuthorizationFilter.OrgAdminOnly"/>), tenant-bound in the service: <c>200 {"resetUrl":"…"|null,"emailed":bool}</c> (the link only while no mailer is configured, #895 W-001)
/// once; the bare <c>404</c> for a missing or another customer's person; <c>409 {"error":"target-is-org-admin"}</c> for a
/// PEER org admin (self-reset allowed); <c>409 {"error":"person-disabled"}</c>;
/// <c>503 {"error":"reset-link-unavailable"}</c> without a frontend base URL. <c>Cache-Control: no-store</c> on every
/// answer, including the filter's 401/403. It is the org tier's one PERSON-id route, allow-listed in
/// <see cref="PersonIdRoutes"/>.
/// </para>
/// <para>
/// <b><c>POST /api/auth/password/forgot {email, orgSlug?}</c> and <c>POST /api/auth/participant/password/forgot {email}</c>
/// — PRE-AUTH</b> (on <see cref="PreAuthAllowlist"/>; #576 decisions 6 and 9): ALWAYS <c>202</c> with an empty body for any
/// well-formed JSON body, after the same wall-clock floor (<see cref="ForgotPasswordTimingOptions"/>), whether or not
/// anything was sent; only a missing or non-JSON body is <c>400</c>. Each has its OWN per-IP limiter
/// (<see cref="ForgotPasswordRateLimitPolicy"/> / <see cref="ParticipantForgotPasswordRateLimitPolicy"/>: <c>429</c>), the
/// login body limit and <c>Cache-Control: no-store</c>; behind them, the in-memory per-email limiter
/// (<see cref="ForgotPasswordEmailLimiter"/>) silently sends nothing past its budget. The participant route takes the
/// exercise only from the request host (<c>IExerciseContext</c>). See <see cref="StaffForgotPasswordService"/> and
/// <see cref="ParticipantForgotPasswordService"/> for when an email is actually sent.
/// </para>
/// <para>
/// <b>Pipeline dependencies</b> (already in Program.cs): <c>app.UseRateLimiter()</c> enforces the policy this slice
/// registers; <c>AddExerciseLifecycleAdmin</c> registers
/// <see cref="StaffCallerContext"/>; <c>AddEasyLoginFoundation</c> registers <see cref="JoinUrlBuilder"/> (each is also
/// TryAdd-ed here so the slice composes on its own); <c>app.UseOrganizationResolution()</c> must precede the routes,
/// as for every <c>/api/org/*</c> route.
/// </para>
/// </remarks>
public static class CredentialEndpoints
{
    private static readonly Action<ILogger, string, Exception?> ForgotPasswordFailed = LoggerMessage.Define<string>(
        LogLevel.Error,
        new EventId(1, "ForgotPasswordFailed"),
        "A forgot-password request failed ({ExceptionType}); the caller was answered 202 as always.");

    /// <summary>The pre-auth "set a password from a link" route.</summary>
    public const string ResetRoute = "/api/auth/password/reset";

    /// <summary>
    /// The reset route's own per-IP rate-limit policy. Its permit count is the staff-login one
    /// (<c>Authentication:RateLimits:StaffLoginPerMinute</c>, default 10 a minute) — the same internet-facing pre-auth
    /// class — but a separate partition (adversarial review S4 on #665).
    /// </summary>
    public const string PasswordResetRateLimitPolicy = "password-reset";

    /// <summary>The pre-auth staff forgot-password route.</summary>
    public const string ForgotRoute = "/api/auth/password/forgot";

    /// <summary>The pre-auth participant forgot-password route (served on an exercise host).</summary>
    public const string ParticipantForgotRoute = "/api/auth/participant/password/forgot";

    /// <summary>
    /// The staff forgot route's own per-IP policy: the staff-login permit count
    /// (<c>Authentication:RateLimits:StaffLoginPerMinute</c>, default 10 a minute) in a separate partition.
    /// </summary>
    public const string ForgotPasswordRateLimitPolicy = "password-forgot";

    /// <summary>
    /// The participant forgot route's own per-IP policy: the participant-login permit count
    /// (<c>Authentication:RateLimits:ParticipantLoginPerMinute</c>, default 10 a minute) in a separate partition.
    /// </summary>
    public const string ParticipantForgotPasswordRateLimitPolicy = "participant-password-forgot";

    /// <summary>The org admin's staff reset route.</summary>
    public const string AdminResetRoute = "/api/org/people/{personId:guid}/password-reset";

    /// <summary>
    /// The org-tier routes that take a PERSON id — the allow-list <c>CompositionRootWiringTests</c> pins, each driven by a
    /// foreign-tenant bare-404 test.
    /// </summary>
    public static IReadOnlySet<(string Method, string Route)> PersonIdRoutes { get; } =
        new HashSet<(string Method, string Route)> { ("POST", AdminResetRoute) };

    /// <summary>Registers the credential services.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection.</returns>
    public static IServiceCollection AddCredentials(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.TryAddSingleton(TimeProvider.System);

        // Its own per-IP partition (S4); AddRateLimiter accumulates option callbacks, so this adds one named policy
        // beside the others and needs no Program.cs change (app.UseRateLimiter() is already in the pipeline).
        services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            options.AddPolicy(PasswordResetRateLimitPolicy, httpContext =>
                RateLimitPartition.GetFixedWindowLimiter(
                    partitionKey: httpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown",
                    factory: _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = AuthRateLimits.StaffLoginPerMinute(
                            httpContext.RequestServices.GetRequiredService<IConfiguration>()),
                        Window = TimeSpan.FromMinutes(1),
                        QueueLimit = 0,
                    }));

            // #576 forgot-password: one more partition each, so a forgot spree spends neither the reset nor a sign-in budget.
            options.AddPolicy(ForgotPasswordRateLimitPolicy, httpContext =>
                RateLimitPartition.GetFixedWindowLimiter(
                    partitionKey: httpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown",
                    factory: _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = AuthRateLimits.StaffLoginPerMinute(
                            httpContext.RequestServices.GetRequiredService<IConfiguration>()),
                        Window = TimeSpan.FromMinutes(1),
                        QueueLimit = 0,
                    }));
            options.AddPolicy(ParticipantForgotPasswordRateLimitPolicy, httpContext =>
                RateLimitPartition.GetFixedWindowLimiter(
                    partitionKey: httpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown",
                    factory: _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = AuthRateLimits.ParticipantLoginPerMinute(
                            httpContext.RequestServices.GetRequiredService<IConfiguration>()),
                        Window = TimeSpan.FromMinutes(1),
                        QueueLimit = 0,
                    }));
        });

        services.AddScoped<CredentialTokenService>();
        services.AddScoped<PasswordResetService>();
        services.AddScoped<AdminPasswordResetService>();

        // #576 forgot-password (both worlds), the participant admin reset and the temporary password.
        services.AddOptions<ForgotPasswordTimingOptions>().BindConfiguration(ForgotPasswordTimingOptions.SectionName);
        services.TryAddSingleton<ForgotPasswordTiming>();
        services.TryAddSingleton<ForgotPasswordEmailLimiter>();
        services.AddScoped<StaffForgotPasswordService>();
        services.AddScoped<ParticipantForgotPasswordService>();
        services.AddScoped<ParticipantCredentialAdminService>();
        services.TryAddSingleton<ParticipantPasswordHasher>();
        services.TryAddScoped<ExerciseFactsReader>();


        // #895: ACS when Email:* is usable, else the no-op mailer (one shared registration; a test host's fake wins).
        services.AddPulseMailer();

        // Converge with the slices that already register these (TryAdd: same singletons / scoped services, any order).
        services.TryAddSingleton<JoinUrlBuilder>();
        services.TryAddScoped<StaffCallerContext>();
        services.TryAddSingleton<SessionConnectionRegistry>();
        services.TryAddSingleton<ISessionConnectionRevoker, SessionConnectionRevoker>();

        return services;
    }

    /// <summary>Maps the two credential routes.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same builder.</returns>
    public static IEndpointRouteBuilder MapCredentialEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        // no-store first, so it is on every answer (the filters run outermost-first).
        endpoints.MapPost(ResetRoute, ResetAsync)
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .RequireRateLimiting(PasswordResetRateLimitPolicy)
            .WithLoginBodyLimit()
            .AllowAnonymousPreAuth();

        endpoints.MapPost(ForgotRoute, StaffForgotAsync)
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .RequireRateLimiting(ForgotPasswordRateLimitPolicy)
            .WithLoginBodyLimit()
            .AllowAnonymousPreAuth();

        endpoints.MapPost(ParticipantForgotRoute, ParticipantForgotAsync)
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .RequireRateLimiting(ParticipantForgotPasswordRateLimitPolicy)
            .WithLoginBodyLimit()
            .AllowAnonymousPreAuth();

        endpoints.MapPost(AdminResetRoute, AdminResetAsync)
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .AddEndpointFilter(OrgAdminAuthorizationFilter.OrgAdminOnly);

        return endpoints;
    }

    private static async Task<IResult> ResetAsync(
        [FromBody] PasswordResetRequest? request,
        [FromServices] PasswordResetService service,
        CancellationToken cancellationToken)
    {
        var result = await service.ResetAsync(request, cancellationToken);

        return result.Outcome switch
        {
            // #575b: a redeemed INVITE answers where to go next (sign in, or "awaiting assignment"); a reset stays 204.
            PasswordResetOutcome.Ok when result.Landing is { } landing => Results.Ok(landing),
            PasswordResetOutcome.Ok => Results.NoContent(),
            PasswordResetOutcome.Invalid => Results.BadRequest(new CredentialErrorDto { Error = result.Error ?? PasswordResetService.InvalidTokenError }),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    private static async Task<IResult> StaffForgotAsync(
        HttpRequest httpRequest,
        [FromServices] StaffForgotPasswordService service,
        [FromServices] ForgotPasswordTiming timing,
        [FromServices] ILoggerFactory loggerFactory,
        CancellationToken cancellationToken)
    {
        var request = await ForgotPasswordRequest.ReadAsync(httpRequest, cancellationToken);
        if (request is null)
        {
            return Results.BadRequest();
        }

        var logger = loggerFactory.CreateLogger(typeof(CredentialEndpoints).FullName!);

        // The floor starts once the body is read, so the answer's timing depends on nothing the server looked up.
        var start = timing.Start();
        await AnswerUniformlyAsync(() => service.RequestAsync(request, cancellationToken), logger, cancellationToken);
        await timing.WaitForFloorAsync(start, cancellationToken);
        return Results.StatusCode(StatusCodes.Status202Accepted);
    }

    private static async Task<IResult> ParticipantForgotAsync(
        HttpRequest httpRequest,
        [FromServices] ParticipantForgotPasswordService service,
        [FromServices] ForgotPasswordTiming timing,
        [FromServices] ILoggerFactory loggerFactory,
        CancellationToken cancellationToken)
    {
        var request = await ForgotPasswordRequest.ReadAsync(httpRequest, cancellationToken);
        if (request is null)
        {
            return Results.BadRequest();
        }

        var logger = loggerFactory.CreateLogger(typeof(CredentialEndpoints).FullName!);

        var start = timing.Start();
        await AnswerUniformlyAsync(() => service.RequestAsync(request, cancellationToken), logger, cancellationToken);
        await timing.WaitForFloorAsync(start, cancellationToken);
        return Results.StatusCode(StatusCodes.Status202Accepted);
    }

    /// <summary>
    /// Runs a forgot-password request so that NOTHING it meets changes the answer: a failure (the database, a provider) is
    /// logged by exception TYPE only (a message could echo the address) and the caller still gets the uniform 202, because
    /// a 500 that only a known email can reach would be exactly the oracle the route exists not to be.
    /// </summary>
    /// <remarks>
    /// Only the REQUEST's own cancellation escapes. A provider or HttpClient timeout is also an
    /// <see cref="OperationCanceledException"/>, and it can only happen for a known email on a mailing host, so it must be
    /// swallowed like any other failure.
    /// </remarks>
    private static async Task AnswerUniformlyAsync(
        Func<Task<int>> request,
        ILogger logger,
        CancellationToken requestAborted)
    {
        try
        {
            await request();
        }
        catch (Exception exception) when (!requestAborted.IsCancellationRequested)
        {
            ForgotPasswordFailed(logger, exception.GetType().Name, null);
        }
    }

    private static async Task<IResult> AdminResetAsync(
        Guid personId,
        [FromServices] AdminPasswordResetService service,
        CancellationToken cancellationToken)
    {
        var result = await service.IssueAsync(personId, cancellationToken);

        return result.Outcome switch
        {
            AdminPasswordResetOutcome.Ok => Results.Ok(new PasswordResetLinkDto { ResetUrl = result.ResetUrl, Emailed = result.Emailed }),
            AdminPasswordResetOutcome.Unauthenticated => Results.Unauthorized(),
            AdminPasswordResetOutcome.Forbidden => Results.StatusCode(StatusCodes.Status403Forbidden),
            AdminPasswordResetOutcome.NotFound => Results.NotFound(),
            AdminPasswordResetOutcome.Conflict => Results.Conflict(new CredentialErrorDto { Error = result.Error ?? string.Empty }),
            AdminPasswordResetOutcome.Unavailable => Results.Json(
                new CredentialErrorDto { Error = result.Error ?? AdminPasswordResetService.LinkUnavailableError },
                statusCode: StatusCodes.Status503ServiceUnavailable),

            // Unreachable: every outcome is handled above. Fail closed.
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }
}

/// <summary>
/// The body of <c>POST /api/auth/password/reset</c>. Nullable members, so a missing field is the uniform
/// <c>invalid-token</c> / a policy <c>400</c>, never a deserialization failure. <see cref="ToString"/> withholds both.
/// </summary>
public sealed class PasswordResetRequest
{
    /// <summary>The raw single-use token (from the link's fragment).</summary>
    [JsonPropertyName("token")]
    public string? Token { get; init; }

    /// <summary>The new password, exactly as typed.</summary>
    [JsonPropertyName("newPassword")]
    public string? NewPassword { get; init; }

    /// <inheritdoc />
    public override string ToString() => "PasswordResetRequest (contents withheld: a token and a password)";
}

/// <summary>
/// The admin reset's one-time answer (#895 W-001): with no mailer, the link to hand to the person; with a mailer
/// configured, no link (<c>resetUrl: null</c>) and whether the email went out.
/// </summary>
public sealed class PasswordResetLinkDto
{
    /// <summary>
    /// The single-use reset link (<c>{FrontendBaseUrl}/staff/reset#token=…</c>) while the host has no mailer; <c>null</c>
    /// once one is configured (email only).
    /// </summary>
    [JsonPropertyName("resetUrl")]
    public required string? ResetUrl { get; init; }

    /// <summary>
    /// The staff admin reset: whether the reset email was accepted for delivery (<c>false</c> with a link means email is
    /// off). Omitted (<c>null</c>) by the participant roster reset, which keeps its own copy-link contract.
    /// </summary>
    [JsonPropertyName("emailed")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? Emailed { get; init; }
}

/// <summary>The error body of the credential routes.</summary>
public sealed class CredentialErrorDto
{
    /// <summary>The error code.</summary>
    [JsonPropertyName("error")]
    public required string Error { get; init; }
}

/// <summary>
/// The temporary-password answer of <c>POST /api/staff/roster/{id}/temporary-password</c> (identity-auth-roles/21,
/// decision 8): the password in clear, shown ONCE to the planner or controller, and when it stops working.
/// <see cref="ToString"/> withholds the password.
/// </summary>
public sealed class ParticipantTemporaryPasswordDto
{
    /// <summary>The one-time temporary password (16 characters from an unambiguous alphabet, in four dash-joined groups).</summary>
    [JsonPropertyName("temporaryPassword")]
    public required string TemporaryPassword { get; init; }

    /// <summary>When it stops working (ISO-8601 round-trip, UTC): 72 hours after it was set.</summary>
    [JsonPropertyName("expiresAt")]
    public required string ExpiresAt { get; init; }

    /// <inheritdoc />
    public override string ToString() => "ParticipantTemporaryPasswordDto (contents withheld: a password)";
}

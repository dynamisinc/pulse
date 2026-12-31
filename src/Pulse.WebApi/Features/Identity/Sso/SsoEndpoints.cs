namespace Pulse.WebApi.Features.Identity.Sso;

using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Features.ExerciseResolution;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.Staff;

/// <summary>Staff sign-in with a work account. <see cref="SsoFlow"/> explains the steps.</summary>
public static partial class SsoEndpoints
{
    /// <summary>The first part of every route here.</summary>
    public const string RoutePrefix = "/api/auth/sso";

    /// <summary>The page the callback returns to. It receives the ticket in the fragment, which browsers send to no server.</summary>
    public const string PagePath = "/staff/sso";

    /// <summary>The <c>code</c> of the answer to somebody who proved who they are and has no way in here.</summary>
    public const string NotStaffCode = "not-staff";

    /// <summary>The refusal of somebody who is listed in their organization but holds no role yet.</summary>
    public const string WaitingCode = "waiting-for-access";

    private const string RateLimitPolicy = "sso";

    // No password can be guessed here. A whole room behind one address signs in at the same time, in three calls each.
    private const int RequestsPerMinute = 120;

    // Room for the state, which is encrypted, and the provider's code.
    private const long MaxBodyBytes = 32 * 1024;

    /// <summary>Registers the feature. Off unless <c>Sso:Enabled</c> is true.</summary>
    /// <param name="services">The services.</param>
    /// <param name="configuration">The configuration with the <c>Sso</c> section.</param>
    /// <returns>The services.</returns>
    public static IServiceCollection AddWorkAccountSignIn(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(configuration);

        services.Configure<SsoOptions>(configuration.GetSection(SsoOptions.SectionName));
        services.AddSingleton<IValidateOptions<SsoOptions>, SsoOptionsValidator>();
        services.AddDataProtection();
        services.AddHttpClient(SsoFlow.HttpClientName, client => client.Timeout = TimeSpan.FromSeconds(10))
            .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false }); // it sends the secret
        services.AddSingleton<SsoFlow>();
        services.TryAddSingleton(TimeProvider.System);
        services.TryAddSingleton<IExerciseSiteDirectory, ExerciseSiteDirectory>();
        services.TryAddSingleton<JoinUrlBuilder>();
        services.AddRateLimiter(options => options.AddPolicy(RateLimitPolicy, context =>
            RateLimitPartition.GetFixedWindowLimiter(
                context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
                _ => new FixedWindowRateLimiterOptions { PermitLimit = RequestsPerMinute, Window = TimeSpan.FromMinutes(1) })));
        return services;
    }

    /// <summary>Maps the routes.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The route builder.</returns>
    public static IEndpointRouteBuilder MapWorkAccountSignIn(this IEndpointRouteBuilder endpoints)
    {
        var group = endpoints.MapGroup(RoutePrefix)
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .RequireRateLimiting(RateLimitPolicy)
            .WithMetadata(new RequestSizeLimitAttribute(MaxBodyBytes));
        group.MapGet("/methods", (SsoFlow sso) => Results.Json(sso.Methods)).AllowAnonymousPreAuth();
        group.MapPost("/start", StartAsync).AllowAnonymousPreAuth();

        // The state in the form does what an antiforgery token would.
        group.MapPost("/callback", CallbackAsync).DisableAntiforgery().AllowAnonymousPreAuth();
        group.MapGet("/callback", ApprovalCallback).AllowAnonymousPreAuth();
        group.MapPost("/complete", CompleteAsync).AllowAnonymousPreAuth();
        return endpoints;
    }

    private static async Task<IResult> StartAsync(
        SsoStartRequest? request,
        HttpContext context,
        SsoFlow sso,
        IExerciseSiteDirectory sites,
        JoinUrlBuilder siteUrls,
        ILoggerFactory loggers,
        CancellationToken cancellationToken)
    {
        if (await FindSiteAsync(context, sites, siteUrls, cancellationToken) is not { } site)
        {
            return Results.BadRequest();
        }

        try
        {
            return await sso.StartAsync(request?.Provider, request?.Challenge, site, cancellationToken) is { } url
                ? Results.Json(new SsoStartDto(url))
                : Results.BadRequest();
        }
        catch (SsoUnavailableException exception)
        {
            LogUnavailable(loggers.CreateLogger(typeof(SsoEndpoints)), exception);
            return Results.Problem(
                detail: "Work account sign-in is not answering. Try again, or use your password.",
                statusCode: StatusCodes.Status503ServiceUnavailable);
        }
    }

    /// <summary>
    /// The site to come back to: the exercise address the page was opened at, when it is one of ours, or else the shared site.
    /// </summary>
    private static async Task<string?> FindSiteAsync(
        HttpContext context, IExerciseSiteDirectory sites, JoinUrlBuilder siteUrls, CancellationToken cancellationToken)
    {
        var hasShared = siteUrls.TryGetBase(out var shared);
        return RequestedSite.Read(context.Request).Host is { } host
            && !(hasShared && string.Equals(new Uri(shared).Host, host, StringComparison.OrdinalIgnoreCase))
            && await sites.IsExerciseAddressAsync(host, cancellationToken)
                ? $"https://{host}"
                : hasShared ? shared : null;
    }

    private static async Task<IResult> CallbackAsync(
        [FromForm] string? state,
        [FromForm] string? code,
        [FromForm] string? error,
        HttpContext context,
        SsoFlow sso,
        JoinUrlBuilder siteUrls,
        CancellationToken cancellationToken)
    {
        var result = await sso.CompleteAsync(state, code, error, cancellationToken);
        return BackToPage(
            context, siteUrls, result.Site, result.Ticket is { } ticket ? $"ticket={ticket}" : $"error={result.Error}");
    }

    /// <summary>
    /// Microsoft's answers about approving the app come here with GET, whatever was asked for: after "Return to the application"
    /// on its approval screen, and after an administrator opened the approval link. A code is never accepted this way.
    /// </summary>
    private static IResult ApprovalCallback(
        [FromQuery] string? state,
        [FromQuery] string? error,
        [FromQuery(Name = "admin_consent")] string? adminConsent,
        HttpContext context,
        SsoFlow sso,
        JoinUrlBuilder siteUrls) =>
        BackToPage(context, siteUrls, sso.SiteOf(state), !string.IsNullOrEmpty(error) ? $"error={SsoErrors.NeedsApproval}"
            : string.IsNullOrEmpty(adminConsent) ? $"error={SsoErrors.Failed}" : "approved=1");

    private static IResult BackToPage(HttpContext context, JoinUrlBuilder siteUrls, string? ownSite, string fragment)
    {
        if ((ownSite ?? (siteUrls.TryGetBase(out var shared) ? shared : null)) is not { } site)
        {
            return Results.BadRequest();
        }

        context.Response.Headers["Referrer-Policy"] = "no-referrer";
        context.Response.Headers.Location = $"{site}{PagePath}#{fragment}";
        return Results.StatusCode(StatusCodes.Status303SeeOther);
    }

    private static async Task<IResult> CompleteAsync(
        SsoCompleteRequest? request,
        HttpContext context,
        SsoFlow sso,
        OrgStaffLoginService login,
        CancellationToken cancellationToken)
    {
        if (sso.Redeem(request?.Ticket, request?.Verifier) is not { } identity)
        {
            return Results.Unauthorized();
        }

        var result = await login.LoginWithWorkAccountAsync(
            identity,
            request?.OrgSlug,
            context.Connection.RemoteIpAddress?.ToString(),
            context.GetHostResolvedExerciseId(),
            cancellationToken);

        // They have proved the address is theirs, so they can be told that it has no way in.
        return result.Outcome == OrgStaffLoginOutcome.Rejected
            ? Results.Problem(
                detail: $"There is no Pulse staff account for {identity.Email} that you can open. Ask your administrator to add you, sign in at your organization's own Pulse address, or use your password.",
                statusCode: StatusCodes.Status403Forbidden,
                extensions: new Dictionary<string, object?> { ["code"] = NotStaffCode })
            : StaffAuthEndpoints.ToResult(result);
    }

    [LoggerMessage(EventId = 1, Level = LogLevel.Error, Message = "The identity provider could not be reached.")]
    private static partial void LogUnavailable(ILogger logger, Exception exception);
}

/// <summary>Request to begin.</summary>
/// <param name="Provider">One of the listed methods.</param>
/// <param name="Challenge">The hash of a random value that the page keeps.</param>
public sealed record SsoStartRequest(string? Provider, string? Challenge);

/// <summary>Where to go.</summary>
/// <param name="Url">The provider's address to open.</param>
public sealed record SsoStartDto(string Url);

/// <summary>Request to finish.</summary>
/// <param name="Ticket">What the page got back.</param>
/// <param name="Verifier">The random value it kept.</param>
/// <param name="OrgSlug">The organization of the address the person began at, if any.</param>
public sealed record SsoCompleteRequest(string? Ticket, string? Verifier, string? OrgSlug = null);

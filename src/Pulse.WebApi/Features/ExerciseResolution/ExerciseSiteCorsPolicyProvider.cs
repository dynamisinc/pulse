namespace Pulse.WebApi.Features.ExerciseResolution;

using Microsoft.AspNetCore.Cors.Infrastructure;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Microsoft.Net.Http.Headers;

/// <summary>
/// Lets the pages of every provisioned exercise site call the shared API (#322), beside the configured frontend
/// address. In use only when <see cref="AppOwnedKey"/> is <c>true</c>; otherwise the fixed policy in <c>Program.cs</c>
/// applies unchanged.
/// </summary>
/// <remarks>
/// <para>
/// <b>Why a switch.</b> App Service has its own CORS list, which overrides the app's while it is not empty. The switch and
/// the emptying of that list are one hand-over (see the runbook), so neither takes effect by deploying this code.
/// </para>
/// <para>
/// <b>An exercise site must name itself.</b> Its origin is allowed only when the request also names that same site
/// (<see cref="RequestedSite"/>), or, on a preflight, asks to send the header that does. A build of the site that does not
/// name its address would be answered from the API's own <c>Host</c>, that is, with ANOTHER exercise's content. This way
/// the browser refuses it instead. The configured frontend address (<c>Authentication:FrontendBaseUrl</c>) is exempt, so
/// its already-open pages keep working; the API's own <c>Host</c> must therefore stay with that site's exercise.
/// </para>
/// <para>
/// <b>Credentials.</b> The live-feed client asks for credentialed requests, so the browser needs the allow header. The API
/// has no cookies: a session token is only ever sent by script that already holds it, so an allowed origin gets no
/// one's session.
/// </para>
/// </remarks>
public sealed class ExerciseSiteCorsPolicyProvider : ICorsPolicyProvider
{
    /// <summary>Set to <c>true</c> when the App Service CORS list has been emptied and the app answers CORS itself.</summary>
    public const string AppOwnedKey = "Cors:AppOwned";

    private readonly DefaultCorsPolicyProvider _inner;
    private readonly IExerciseSiteDirectory _sites;

    /// <summary>Creates the provider.</summary>
    /// <param name="options">The policies registered in <c>Program.cs</c>.</param>
    /// <param name="sites">The provisioned exercise addresses.</param>
    public ExerciseSiteCorsPolicyProvider(IOptions<CorsOptions> options, IExerciseSiteDirectory sites)
    {
        ArgumentNullException.ThrowIfNull(options);
        ArgumentNullException.ThrowIfNull(sites);

        _inner = new DefaultCorsPolicyProvider(options);
        _sites = sites;
    }

    /// <inheritdoc />
    public async Task<CorsPolicy?> GetPolicyAsync(HttpContext context, string? policyName)
    {
        ArgumentNullException.ThrowIfNull(context);

        // The answer depends on the origin, a refusal included, so no cache may replay it to another origin. (A request
        // without an Origin never gets here.)
        context.Response.Headers.Append(HeaderNames.Vary, HeaderNames.Origin);

        var configured = await _inner.GetPolicyAsync(context, policyName);
        var origin = context.Request.Headers.Origin.ToString();
        if (configured is null || origin.Length == 0)
        {
            return configured;
        }

        if (!configured.IsOriginAllowed(origin)
            && !(TryGetHttpsHost(origin, out var host)
                && NamesItself(context.Request, host)
                && await _sites.IsExerciseAddressAsync(host, context.RequestAborted)))
        {
            return configured; // Refused, exactly as the fixed policy refuses it.
        }

        return new CorsPolicyBuilder(origin)
            .AllowAnyHeader()
            .AllowAnyMethod()
            .WithExposedHeaders([.. configured.ExposedHeaders])
            .AllowCredentials()
            .Build();
    }

    /// <summary>The host of an <c>https</c> origin on the default port, normalized; anything else is refused.</summary>
    private static bool TryGetHttpsHost(string origin, out string host)
    {
        const string Scheme = "https://";
        host = string.Empty;

        // Everything after the scheme must BE a host name: a port, path, user-info or "null" origin all fail here.
        return origin.StartsWith(Scheme, StringComparison.Ordinal)
            && ExerciseHostName.TryNormalize(origin[Scheme.Length..], out host);
    }

    private static bool NamesItself(HttpRequest request, string originHost)
    {
        var site = RequestedSite.Read(request);
        if (site.IsNamed)
        {
            return string.Equals(site.Host, originHost, StringComparison.Ordinal);
        }

        // A preflight cannot carry the header, only announce it. The request that follows is checked by value.
        return HttpMethods.IsOptions(request.Method)
            && request.Headers.ContainsKey(HeaderNames.AccessControlRequestMethod)
            && request.Headers.GetCommaSeparatedValues(HeaderNames.AccessControlRequestHeaders)
                .Contains(RequestedSite.HeaderName, StringComparer.OrdinalIgnoreCase);
    }
}

/// <summary>Registration of <see cref="ExerciseSiteCorsPolicyProvider"/>.</summary>
public static class ExerciseSiteCorsExtensions
{
    /// <summary>
    /// Lets exercise sites call the API when <see cref="ExerciseSiteCorsPolicyProvider.AppOwnedKey"/> is <c>true</c>. Call
    /// it after <c>AddCors</c>. With the key unset, false or unreadable it registers nothing.
    /// </summary>
    /// <param name="services">The service collection.</param>
    /// <param name="configuration">The host configuration.</param>
    /// <returns>The same collection, for chaining.</returns>
    public static IServiceCollection AddExerciseSiteCors(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);

        if (bool.TryParse(configuration[ExerciseSiteCorsPolicyProvider.AppOwnedKey], out var appOwned) && appOwned)
        {
            services.TryAddSingleton(TimeProvider.System);
            services.TryAddSingleton<IExerciseSiteDirectory, ExerciseSiteDirectory>();
            services.Replace(ServiceDescriptor.Transient<ICorsPolicyProvider, ExerciseSiteCorsPolicyProvider>());
        }

        return services;
    }
}

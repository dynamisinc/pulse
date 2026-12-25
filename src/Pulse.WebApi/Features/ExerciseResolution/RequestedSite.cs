namespace Pulse.WebApi.Features.ExerciseResolution;

using Microsoft.AspNetCore.Http;

/// <summary>
/// The site address a request says it was sent from (#322, #938). Every exercise has its own site address, but all
/// sites share ONE API address, so the API's own <c>Host</c> cannot tell the exercises apart. The site therefore names
/// the address it was opened at, and <see cref="ExerciseResolutionMiddleware"/> resolves that name exactly as it
/// resolves a <c>Host</c>.
/// </summary>
/// <remarks>
/// <para>
/// <b>Where it is read.</b> The <see cref="HeaderName"/> header on any route, plus the <see cref="QueryParameterName"/>
/// query parameter under <c>/hubs</c> only: a browser cannot set a header on a WebSocket upgrade (the same reason, and
/// the same path limit, as <c>SessionTokenExtractor</c>). Anywhere else the query parameter is ignored.
/// </para>
/// <para>
/// <b>Trust (COR-001).</b> The value is chosen by the client, as <c>Host</c> always was, so it selects which exercise is
/// ASKED FOR and proves nothing. It does reach further than <c>Host</c>: any stored address works, not only those bound to
/// the App Service, so an exercise is reachable (for its name, and to attempt a sign-in) as soon as it exists. What keeps exercises apart is unchanged: a participant session is refused on any
/// exercise but its own (<c>SessionAuthenticationMiddleware</c>, <c>ExerciseRealtimeHub</c>). <c>X-Forwarded-Host</c> is
/// still ignored.
/// </para>
/// <para>
/// <b>Fail closed.</b> A request that names a site (<see cref="IsNamed"/>) is resolved from that name alone. An empty,
/// malformed, repeated or unknown name resolves to NO exercise; it never falls back to <c>Host</c>, which on the shared
/// API address would silently show some other exercise.
/// </para>
/// </remarks>
public readonly record struct RequestedSite
{
    /// <summary>The request header that names the site.</summary>
    public const string HeaderName = "X-Pulse-Site";

    /// <summary>The query parameter that names the site, honoured under <c>/hubs</c> only.</summary>
    public const string QueryParameterName = "pulse_site";

    private const string HubPathPrefix = "/hubs";

    private RequestedSite(bool isNamed, string? host)
    {
        IsNamed = isNamed;
        Host = host;
    }

    /// <summary>Whether the request named a site at all, even an unusable one. <c>false</c> means: use <c>Host</c>.</summary>
    public bool IsNamed { get; }

    /// <summary>
    /// The normalized site host name; <c>null</c> when none was named, or when the name is empty, malformed or repeated.
    /// </summary>
    public string? Host { get; }

    /// <summary>Reads the site a request names.</summary>
    /// <param name="request">The current request.</param>
    /// <returns>The named site; see <see cref="IsNamed"/> and <see cref="Host"/>.</returns>
    public static RequestedSite Read(HttpRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);

        // ContainsKey, not Count: a header or parameter sent with no value still NAMES a site (an unusable one).
        var inHeader = request.Headers.TryGetValue(HeaderName, out var headerValues);
        var fromQuery = default(Microsoft.Extensions.Primitives.StringValues);
        var inQuery = request.Path.StartsWithSegments(HubPathPrefix, StringComparison.OrdinalIgnoreCase)
            && request.Query.TryGetValue(QueryParameterName, out fromQuery);

        if (!inHeader && !inQuery)
        {
            return new RequestedSite(isNamed: false, host: null);
        }

        // Exactly one value across both places. Two values, even equal ones, are ambiguous and refused.
        var isSingle = headerValues.Count + fromQuery.Count == 1;
        var raw = inHeader ? headerValues.ToString() : fromQuery.ToString();

        return new RequestedSite(
            isNamed: true,
            host: isSingle && ExerciseHostName.TryNormalize(raw, out var host) ? host : null);
    }
}

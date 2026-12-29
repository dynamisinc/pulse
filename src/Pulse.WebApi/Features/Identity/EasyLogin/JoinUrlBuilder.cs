namespace Pulse.WebApi.Features.Identity.EasyLogin;

using Microsoft.Extensions.Configuration;

/// <summary>
/// Builds a participant's personal join URL, <c>{Authentication:FrontendBaseUrl}/join/{token}</c> (EL-6). The base
/// is the SPA origin (the same app setting CORS uses and <c>infrastructure/modules/webapp.bicep</c> provisions),
/// never <c>Exercise.Hostname</c>: in UAT the exercise host is the API host, while participants open the SPA host.
/// </summary>
/// <remarks>
/// <para>
/// <b>Never guessed.</b> When the base is unset, blank, relative, not <c>http</c>/<c>https</c>, or carries a query,
/// fragment or user-info (none of which can prefix a path), <see cref="Build"/> returns <c>null</c> and
/// <see cref="IsAvailable"/> is <c>false</c>: links are unavailable (<c>joinLinksAvailable: false</c>), not pointed
/// at a host someone hoped was right.
/// </para>
/// <para>
/// <b>An exercise with its own site address (#938).</b> <see cref="ExerciseSitesKey"/> optionally lists the exercises
/// whose participants open a different address: <c>{exerciseId}={site base}</c>, comma-separated. Participant links for a
/// listed exercise use its own base; every other exercise, and every staff link, keeps <see cref="FrontendBaseUrlKey"/>.
/// A listed exercise whose base is unusable, or that is listed twice with different bases, has NO links: falling back
/// to the shared base would send its participants to another exercise's site. The setting only shapes the text of a
/// link. An entry whose exercise id is mistyped cannot be matched to an exercise, so the intended one keeps the shared
/// base; the startup check warns about an id that is not a GUID. It never decides which exercise a request belongs to (that is the named site or the request host, COR-001).
/// </para>
/// <para>
/// <b>A join URL is a bearer credential.</b> It is returned to staff only and must never reach a log, a telemetry
/// event, an exception message or an error body. This type does not log.
/// </para>
/// <para>
/// The setting is read on each call (it is one dictionary lookup), so the builder is a stateless singleton that
/// follows configuration reloads.
/// </para>
/// </remarks>
public sealed class JoinUrlBuilder
{
    /// <summary>The configuration key of the SPA origin, verbatim as <c>webapp.bicep</c> provisions it (<c>Authentication__FrontendBaseUrl</c>).</summary>
    public const string FrontendBaseUrlKey = "Authentication:FrontendBaseUrl";

    /// <summary>
    /// The optional per-exercise site list, <c>{exerciseId}={site base}</c> comma-separated
    /// (<c>Authentication__ExerciseSites</c> in App Service). Unset or empty: every exercise uses <see cref="FrontendBaseUrlKey"/>.
    /// </summary>
    public const string ExerciseSitesKey = "Authentication:ExerciseSites";

    /// <summary>The SPA route segment the token follows (<c>/join/:token</c>, story 08).</summary>
    public const string JoinPathSegment = "join";

    /// <summary>The path segment under <see cref="JoinPathSegment"/> that marks a group link (story 15).</summary>
    public const string GroupPathSegment = "guest";

    private readonly IConfiguration _configuration;

    /// <summary>Creates the builder over the host configuration.</summary>
    /// <param name="configuration">The configuration holding <see cref="FrontendBaseUrlKey"/> and <see cref="ExerciseSitesKey"/>.</param>
    public JoinUrlBuilder(IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        _configuration = configuration;
    }

    /// <summary>Whether a usable join base is configured for the exercise, i.e. whether <see cref="Build"/> can return a URL at all.</summary>
    /// <param name="exerciseId">The exercise whose participants the links are for (server-resolved).</param>
    /// <returns><c>true</c> when join links can be built for it.</returns>
    public bool IsAvailableFor(Guid exerciseId) => TryGetParticipantBase(exerciseId, out _);

    /// <summary>
    /// Builds the join URL for a raw link token: the exercise's configured base with any trailing slash removed, then
    /// <c>/join/</c>, then the token (escaped as a path segment; a base64url token needs no escaping).
    /// </summary>
    /// <param name="exerciseId">The exercise the link signs its participant into.</param>
    /// <param name="token">The raw link token (non-empty).</param>
    /// <returns>The absolute join URL, or <c>null</c> when no usable base is configured.</returns>
    public string? Build(Guid exerciseId, string token)
    {
        ArgumentException.ThrowIfNullOrEmpty(token);

        if (!TryGetParticipantBase(exerciseId, out var baseUrl))
        {
            return null;
        }

        return $"{baseUrl}/{JoinPathSegment}/{Uri.EscapeDataString(token)}";
    }

    /// <summary>The address of the exercise's group link (story 15), <c>{site}/join/guest/{token}</c>, or <c>null</c> as for <see cref="Build"/>.</summary>
    /// <param name="exerciseId">The exercise the link belongs to.</param>
    /// <param name="token">The raw group-link token.</param>
    /// <returns>The absolute address, or <c>null</c>.</returns>
    public string? BuildGroup(Guid exerciseId, string token)
    {
        ArgumentException.ThrowIfNullOrEmpty(token);

        return TryGetParticipantBase(exerciseId, out var baseUrl)
            ? $"{baseUrl}/{JoinPathSegment}/{GroupPathSegment}/{Uri.EscapeDataString(token)}"
            : null;
    }

    /// <summary>
    /// Reads and validates the shared base (staff links, and any exercise without its own site): an absolute <c>http</c>/<c>https</c> URL with no query, fragment or
    /// user-info, normalised to <c>scheme://authority/path</c> with every trailing slash trimmed. Public so the other
    /// SPA links (identity-auth-roles/21's staff reset link) build on the SAME validated base instead of re-parsing it.
    /// </summary>
    /// <param name="baseUrl">The normalised base on success; empty otherwise.</param>
    /// <returns><c>true</c> when a usable base is configured.</returns>
    public bool TryGetBase(out string baseUrl) => TryNormalizeBase(_configuration[FrontendBaseUrlKey], out baseUrl);

    /// <summary>
    /// The base for links a PARTICIPANT of <paramref name="exerciseId"/> opens (join and password reset): the exercise's
    /// own site when <see cref="ExerciseSitesKey"/> lists it, else the shared base (<see cref="TryGetBase"/>).
    /// </summary>
    /// <param name="exerciseId">The exercise the participant belongs to (server-resolved).</param>
    /// <param name="baseUrl">The normalised base on success; empty otherwise.</param>
    /// <returns><c>true</c> when a usable base is configured; <c>false</c> when a listed exercise's entry is unusable.</returns>
    public bool TryGetParticipantBase(Guid exerciseId, out string baseUrl)
    {
        var sites = ParseExerciseSites(_configuration[ExerciseSitesKey], out _);
        if (!sites.TryGetValue(exerciseId, out var site))
        {
            return TryGetBase(out baseUrl);
        }

        baseUrl = site ?? string.Empty;
        return site is not null;
    }

    /// <summary>
    /// Parses <see cref="ExerciseSitesKey"/>. A listed exercise maps to its normalised base, or to <c>null</c> when that
    /// base is unusable or contradicts another entry for the same exercise (its links are then unavailable).
    /// </summary>
    /// <param name="raw">The raw setting value.</param>
    /// <param name="rejected">How many entries could not be used as written (no exercise id, a bad base or a contradiction).</param>
    /// <returns>The listed exercises.</returns>
    internal static IReadOnlyDictionary<Guid, string?> ParseExerciseSites(string? raw, out int rejected)
    {
        var sites = new Dictionary<Guid, string?>();
        rejected = 0;

        foreach (var entry in (raw ?? string.Empty).Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries))
        {
            var parts = entry.Split('=', 2, StringSplitOptions.TrimEntries);
            if (!Guid.TryParse(parts[0], out var exerciseId) || exerciseId == Guid.Empty)
            {
                rejected++;
                continue;
            }

            var site = parts.Length == 2 && TryNormalizeBase(parts[1], out var normalized) && IsSecureOrLoopback(normalized)
                ? normalized
                : null;
            if (sites.TryGetValue(exerciseId, out var existing) && !string.Equals(existing, site, StringComparison.Ordinal))
            {
                site = null;
            }

            if (site is null)
            {
                rejected++;
            }

            sites[exerciseId] = site;
        }

        return sites;
    }

    /// <summary>A join link is a bearer credential, so an exercise's own site must be https (loopback excepted, for local use).</summary>
    private static bool IsSecureOrLoopback(string baseUrl)
    {
        var uri = new Uri(baseUrl);
        return uri.Scheme == Uri.UriSchemeHttps || uri.IsLoopback;
    }

    private static bool TryNormalizeBase(string? raw, out string baseUrl)
    {
        baseUrl = string.Empty;

        var configured = raw?.Trim();
        if (string.IsNullOrEmpty(configured)
            || !Uri.TryCreate(configured, UriKind.Absolute, out var uri)
            || (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp)
            || !string.IsNullOrEmpty(uri.Query)
            || !string.IsNullOrEmpty(uri.Fragment)
            || !string.IsNullOrEmpty(uri.UserInfo)
            || string.IsNullOrEmpty(uri.Host))
        {
            return false;
        }

        baseUrl = uri.GetLeftPart(UriPartial.Path).TrimEnd('/');
        return true;
    }
}

namespace Pulse.WebApi.Features.Identity.Sessions;

using System.Collections.Generic;
using System.Linq;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;

/// <summary>
/// The complete, closed list of routes reachable WITHOUT a live session (identity-auth-roles/11). Every other
/// mapped endpoint — minimal API, MVC controller, and SignalR hub alike — is denied by the default-deny
/// fallback policy <see cref="SessionAuthorizationExtensions.AddSessionAuthorization"/> registers.
/// </summary>
/// <remarks>
/// <para>
/// <b>This list is the ONLY hand-maintained artifact in the gate.</b> Adding to it must be a deliberate,
/// reviewed diff — never an accidental omission. It is single-sourced here so the runtime marks
/// (<see cref="SessionAuthorizationExtensions.AllowAnonymousPreAuth{TBuilder}"/> at each allowlisted mapping
/// call site) and the anonymous-access regression suite (identity-auth-roles/14, which enumerates the LIVE
/// <see cref="EndpointDataSource"/> rather than a static list) cannot drift apart.
/// </para>
/// <para>
/// <b>Why each entry is here.</b>
/// <list type="bullet">
///   <item><description><c>/api/exercise-context</c> — exercise-isolation/08: the login pages need a resolved
///   scope before a session exists.</description></item>
///   <item><description>The three login endpoints — they ESTABLISH the session; each fails closed on its own
///   with anti-enumeration 401s and its own rate-limiter policy.</description></item>
///   <item><description>The two easy-login sign-ins (feature easy-login, EL-7 / EL-9): <c>/api/auth/join</c> (the
///   personal-link token in the POST body, story 03) and <c>/api/auth/word</c> (sign-in name + today's word,
///   story 05). Like the three above they ESTABLISH a session, answer every refusal with the same bodyless 401,
///   carry the 16 KiB login body limit and their own rate-limiter policy (<c>easy-login-join</c> /
///   <c>easy-login-word</c>), and take the exercise only from the Host-resolved scope.</description></item>
///   <item><description><c>/api/auth/guest</c> (easy-login/15) — a group-link token and a typed name in the POST body.
///   It ESTABLISHES a session, and is the ONE route here that creates an account: an exception to COR-011, refused
///   outright unless <c>Authentication:EasyLogin:GroupLinkEnabled</c> is on, and bounded by the link's own guest limit.
///   Same body limit and no-store as the two above, its own rate-limiter policy (<c>easy-login-guest</c>), and a bodyless
///   401 for a token the exercise does not know.</description></item>
///   <item><description><c>/api/auth/refresh</c> — self-gating: the refresh token IS the credential, read from
///   the request body.</description></item>
///   <item><description><c>/api/auth/logout</c> — deliberately a no-op 204 with no session. A client whose
///   token already expired must still be able to complete logout idempotently; 401-ing it would strand the SPA
///   on a dead session. It invalidates nothing when there is nothing to invalidate, discloses nothing either
///   way, and is not a write path.</description></item>
///   <item><description><c>/health</c>, <c>/health/ready</c> — platform liveness/readiness probes, which
///   present no credential by construction.</description></item>
///   <item><description>The <c>/api/ops/*</c> endpoints (including #575b's <c>/api/ops/organizations</c> and #847's
///   <c>/api/ops/organizations/{slug}/admin-invite</c>, the first-admin invite re-issue) — secret-gated by <c>X-Bootstrap-Secret</c>
///   (404 when unconfigured). That secret IS their credential, exactly as the refresh token is
///   <c>/api/auth/refresh</c>'s. They MUST be allowlisted rather than left to the fallback policy:
///   <c>AuthorizationMiddleware</c> runs BEFORE the handler's secret check, and bootstrap by definition runs
///   against an empty database with no session to present — so default-deny would 401 a legitimate,
///   secret-bearing call and break the UAT go-live runbook. (The 2026-07-25 endpoint audit classified these
///   "correctly gated" and omitted them from its 8-route allowlist; this is that list's one correction.)
///   </description></item>
///   <item><description><c>/api/auth/password/reset</c> (identity-auth-roles/21, #576) — sets a password from a
///   single-use invite/reset link, so the person has no session to present: the 256-bit token in the body IS the
///   credential (like the refresh token). Uniform <c>400 invalid-token</c> for every bad token, the staff-login per-IP
///   limiter, the 16 KiB login body limit, no-store.
///   </description></item>
///   <item><description><c>/api/auth/password/forgot</c> and <c>/api/auth/participant/password/forgot</c>
///   (identity-auth-roles/21, #576 decisions 6 and 9) — "I forgot my password" is asked by someone who by definition has
///   no session. Each ALWAYS answers 202 with an empty body after a wall-clock floor (anti-enumeration), has its own per-IP
///   limiter, the 16 KiB login body limit, an in-memory per-email limit and no-store; it never returns a token or a link
///   (a link goes only to the address itself, and only when a mailer is configured). The participant route takes the
///   exercise only from the Host-resolved scope.
///   </description></item>
///   <item><description><c>/api/auth/participant/methods</c> (identity-auth-roles/22) — which of the three participant
///   sign-in forms the host-resolved exercise allows, so the sign-in page can leave the others out. Three booleans, no
///   exercise name or id; an unknown host is a bare 404.</description></item>
///   <item><description><c>/api/auth/participant/branding</c> — the brand name, logo and colors a planner chose for the
///   host-resolved exercise's sign-in pages. The logo is a read URL for that one image, no other exercise media; no exercise
///   name or id; an unknown host is a bare 404.</description></item>
///   <item><description><c>/api/auth/staff/cadence</c> — opens Pulse from Cadence. The one-time code in the body IS the
///   credential; every refusal is the same bodyless 401, behind the staff-login rate limiter.</description></item>
///   <item><description><c>/api/auth/sso/*</c> — signing in with a work account. The first three make no session and read
///   no account: which providers there are, the provider's address to open, and what the provider posts back. The last needs
///   an encrypted ticket and the value kept by the browser that began. Off unless an environment turns it on.</description></item>
///   <item><description><c>/api/build</c> (#617) — the running build's commit, polled credential-less by the
///   Deploy Backend smoke to prove the NEW build is serving. Returns only <c>{"commit":"…"}</c>, no-store.
///   </description></item>
/// </list>
/// </para>
/// <para>
/// <b>Deliberately NOT here:</b> both <c>/hubs/exercise</c> endpoints (the connection and its
/// <c>/negotiate</c> sibling) — an unauthenticated client provably received a live <c>PostReceived</c> frame
/// (#359, exploit 3), so the hub is gated like everything else.
/// </para>
/// </remarks>
public static class PreAuthAllowlist
{
    /// <summary>
    /// The key used for an endpoint that declares no HTTP method constraint (the health-check endpoints).
    /// </summary>
    public const string AnyMethod = "*";

    /// <summary>
    /// The allowlist, as <c>"{METHOD} {routePattern}"</c> keys matching
    /// <see cref="RoutePattern.RawText"/>. Every entry is explained above.
    /// </summary>
    public static IReadOnlySet<string> Routes { get; } = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "GET /api/exercise-context",
        "POST /api/auth/login",
        "POST /api/auth/staff/login",
        "POST /api/auth/staff/login/choose",
        "POST /api/auth/staff/cadence",
        "GET /api/auth/sso/methods",
        "POST /api/auth/sso/start",
        "POST /api/auth/sso/callback",
        "GET /api/auth/sso/callback",
        "POST /api/auth/sso/complete",
        "POST /api/auth/password/reset",
        "POST /api/auth/password/forgot",
        "POST /api/auth/participant/password/forgot",
        "GET /api/auth/participant/methods",
        "GET /api/auth/participant/branding",
        "POST /api/auth/shared",
        "POST /api/auth/join",
        "POST /api/auth/word",
        "POST /api/auth/guest",
        "POST /api/auth/refresh",
        "POST /api/auth/logout",
        $"{AnyMethod} /health",
        $"{AnyMethod} /health/ready",
        "POST /api/ops/bootstrap-exercise",
        "POST /api/ops/organizations",
        "POST /api/ops/organizations/{slug}/admin-invite",
        "POST /api/ops/seed-engine-content",
        "POST /api/ops/bind-participant-persona",
        "GET /api/build",
        "POST /api/auth/device-check",
        $"{AnyMethod} /hubs/device-check",
        $"{AnyMethod} /hubs/device-check/negotiate",
    };

    /// <summary>
    /// The allowlist keys an endpoint would match — one per declared HTTP method, or a single
    /// <see cref="AnyMethod"/> key when the endpoint constrains no method.
    /// </summary>
    /// <param name="endpoint">A mapped route endpoint from the live <see cref="EndpointDataSource"/>.</param>
    /// <returns>The candidate keys for <paramref name="endpoint"/>.</returns>
    public static IEnumerable<string> KeysFor(RouteEndpoint endpoint)
    {
        ArgumentNullException.ThrowIfNull(endpoint);

        var pattern = endpoint.RoutePattern.RawText ?? string.Empty;
        var methods = endpoint.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods;

        return methods is null || methods.Count == 0
            ? [$"{AnyMethod} {Normalize(pattern)}"]
            : methods.Select(method => $"{method} {Normalize(pattern)}");
    }

    /// <summary>Whether <paramref name="endpoint"/> is reachable without a live session.</summary>
    /// <param name="endpoint">A mapped route endpoint from the live <see cref="EndpointDataSource"/>.</param>
    /// <returns><c>true</c> when every one of its keys is allowlisted; otherwise <c>false</c> (fail closed).</returns>
    public static bool Contains(RouteEndpoint endpoint) => KeysFor(endpoint).All(Routes.Contains);

    /// <summary>Leading-slash-normalizes a raw route pattern so the keys compare consistently.</summary>
    private static string Normalize(string pattern)
        => pattern.StartsWith('/') ? pattern : "/" + pattern;
}

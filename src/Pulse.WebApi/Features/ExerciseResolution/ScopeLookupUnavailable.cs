namespace Pulse.WebApi.Features.ExerciseResolution;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

/// <summary>
/// A lookup that decides a request's scope (host → exercise, or token → session) could not be COMPLETED, for example
/// because the database timed out or dropped the connection. It says nothing about the answer: "we could not ask" is not
/// "no exercise uses this host" or "not signed in" (#1020).
/// </summary>
public sealed class ScopeLookupUnavailableException : Exception
{
    /// <summary>Creates the exception.</summary>
    /// <param name="message">Which lookup failed. Never contains token material.</param>
    /// <param name="innerException">The failure itself.</param>
    public ScopeLookupUnavailableException(string message, Exception innerException)
        : base(message, innerException)
    {
    }
}

/// <summary>
/// How a request whose scope lookup failed is answered: <c>503</c> with <c>Retry-After</c>, never the 401, 403 or 404 that
/// would tell a signed-in participant's browser that it has been refused (#1020). It stays fail-closed: no scope is set, no
/// session is honored, and no handler that needs either one runs.
/// </summary>
/// <remarks>
/// The middlewares only answer 503 themselves when the request cannot go on. A pre-auth route goes on, because some of them
/// (health, build info, refresh, logout, the ops secrets) need no scope; the ones that do need the host's exercise carry
/// <see cref="RequireScopeLookup{TBuilder}"/>.
/// </remarks>
public static class ScopeLookupUnavailable
{
    /// <summary>The <c>Retry-After</c> value, in seconds.</summary>
    public const int RetryAfterSeconds = 2;

    private const string FailedKey = "Pulse.ExerciseResolution.ScopeLookupFailed";

    /// <summary>Records that a scope lookup for this request could not be completed.</summary>
    /// <param name="context">The current request context.</param>
    public static void SetScopeLookupFailed(this HttpContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        context.Items[FailedKey] = true;
    }

    /// <summary>Whether a scope lookup for this request could not be completed.</summary>
    /// <param name="context">The current request context.</param>
    /// <returns><c>true</c> when a lookup failed; <c>false</c> when every lookup got an answer.</returns>
    public static bool HasScopeLookupFailed(this HttpContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        return context.Items.ContainsKey(FailedKey);
    }

    /// <summary>Sets the 503 answer. The caller must not continue the pipeline.</summary>
    /// <param name="context">The current request context.</param>
    public static void Reject(HttpContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        context.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
        context.Response.Headers.RetryAfter = RetryAfterSeconds.ToString(System.Globalization.CultureInfo.InvariantCulture);
        context.Response.Headers.CacheControl = "no-store";
    }

    /// <summary>The 503 answer, for an endpoint handler or filter to return.</summary>
    /// <param name="context">The current request context.</param>
    /// <returns>A result that writes nothing more.</returns>
    public static IResult RejectResult(HttpContext context)
    {
        Reject(context);
        return Results.Empty;
    }

    /// <summary>
    /// Marks a PRE-AUTH endpoint whose answer depends on the exercise the host resolved to. When that lookup failed and no
    /// session supplied the scope instead, the endpoint answers 503 rather than "no such exercise" or "wrong credential".
    /// </summary>
    /// <typeparam name="TBuilder">The endpoint builder type.</typeparam>
    /// <param name="builder">The endpoint.</param>
    /// <returns>The same builder, for chaining.</returns>
    public static TBuilder RequireScopeLookup<TBuilder>(this TBuilder builder)
        where TBuilder : IEndpointConventionBuilder
        => builder.AddEndpointFilter(async (invocation, next) =>
        {
            var context = invocation.HttpContext;
            if (context.HasScopeLookupFailed() && context.User.Identity?.IsAuthenticated != true)
            {
                return RejectResult(context);
            }

            return await next(invocation);
        });
}

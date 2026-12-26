namespace Pulse.WebApi.Features.DirectMessages;

using System.Globalization;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>
/// The DM rate-limit policy (NFR-009, direct-messages story 01): ONE token bucket per SESSION. A burst of
/// <see cref="TokenLimit"/>, then one token every <see cref="ReplenishmentSeconds"/> seconds, which no human typing a
/// conversation reaches and a script does. A rejection is <c>429</c> ProblemDetails with <c>Retry-After</c>.
/// </summary>
/// <remarks>
/// <para>
/// Registered twice, as one instance per policy name: <see cref="PolicyName"/> (sends) and <see cref="MarkReadPolicyName"/>
/// (the read marker). Each instance prefixes its partition keys with its own policy name, so the two buckets are separate
/// by construction, whatever the framework does with keys, and opening threads never spends a session's send allowance.
/// </para>
/// <para>
/// Keyed by the server-issued session id from the authenticated principal, never a client value. A request with no
/// session never reaches a DM handler (the default-deny gate answers it first); it shares one <c>anonymous</c> bucket per
/// policy here.
/// </para>
/// </remarks>
public sealed class DmRateLimiterPolicy : IRateLimiterPolicy<string>
{
    /// <summary>The policy name the send routes require.</summary>
    public const string PolicyName = "dm-send";

    /// <summary>The policy name the read-marker route requires (same sizing, its own buckets).</summary>
    public const string MarkReadPolicyName = "dm-read";

    /// <summary>Sends admitted back to back.</summary>
    public const int TokenLimit = 20;

    /// <summary>Seconds per restored token (20 a minute sustained).</summary>
    public const int ReplenishmentSeconds = 3;

    /// <summary>The <c>Retry-After</c> used when the limiter cannot say.</summary>
    public const int FallbackRetryAfterSeconds = 5;

    /// <summary>The readable 429 detail.</summary>
    public const string RateLimitedMessage = "You're sending messages too quickly. Wait a few seconds, then try again.";

    private readonly string _policyName;

    /// <summary>Creates the policy registered under <paramref name="policyName"/>.</summary>
    /// <param name="policyName"><see cref="PolicyName"/> or <see cref="MarkReadPolicyName"/>.</param>
    public DmRateLimiterPolicy(string policyName)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(policyName);
        _policyName = policyName;
    }

    /// <inheritdoc />
    public Func<OnRejectedContext, CancellationToken, ValueTask>? OnRejected => OnRejectedAsync;

    /// <summary>
    /// The partition key for a request under <paramref name="policyName"/>: the policy name, then the session id or
    /// <c>anonymous</c>.
    /// </summary>
    /// <param name="policyName">The policy the key is for.</param>
    /// <param name="httpContext">The request.</param>
    /// <returns>The partition key.</returns>
    public static string PartitionKeyFor(string policyName, HttpContext httpContext)
    {
        ArgumentNullException.ThrowIfNull(httpContext);

        var identity = SessionPrincipal.Read(httpContext.User);
        return identity is null ? $"{policyName}:anonymous" : $"{policyName}:session:{identity.SessionId:D}";
    }

    /// <inheritdoc />
    public RateLimitPartition<string> GetPartition(HttpContext httpContext)
    {
        ArgumentNullException.ThrowIfNull(httpContext);

        return RateLimitPartition.GetTokenBucketLimiter(
            PartitionKeyFor(_policyName, httpContext),
            _ => new TokenBucketRateLimiterOptions
            {
                TokenLimit = TokenLimit,
                TokensPerPeriod = 1,
                ReplenishmentPeriod = TimeSpan.FromSeconds(ReplenishmentSeconds),
                QueueLimit = 0,
                AutoReplenishment = true,
            });
    }

    private static async ValueTask OnRejectedAsync(OnRejectedContext context, CancellationToken cancellationToken)
    {
        var httpContext = context.HttpContext;
        var retryAfterSeconds = context.Lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter)
            ? Math.Max(1, (int)Math.Ceiling(retryAfter.TotalSeconds))
            : FallbackRetryAfterSeconds;
        httpContext.Response.Headers.RetryAfter = retryAfterSeconds.ToString(CultureInfo.InvariantCulture);

        await Results.Problem(detail: RateLimitedMessage, statusCode: StatusCodes.Status429TooManyRequests)
            .ExecuteAsync(httpContext)
            .ConfigureAwait(false);
    }
}

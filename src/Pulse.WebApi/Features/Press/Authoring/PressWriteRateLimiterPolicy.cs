namespace Pulse.WebApi.Features.Press.Authoring;

using System.Globalization;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;
using Pulse.WebApi.Features.Media;

/// <summary>
/// The <c>press-write</c> rate-limit policy (NFR-009, press-room story 04): ONE token bucket per ACCOUNT shared by the
/// participant release writes (create, autosave, delete). Sized for a debounced autosave (a burst of
/// <see cref="TokenLimit"/>, then <see cref="TokensPerSecond"/> sustained), keyed like the media upload limit (the stable
/// account, never the session or the IP). A rejection is <c>429</c> ProblemDetails with <c>Retry-After</c>.
/// </summary>
public sealed class PressWriteRateLimiterPolicy : IRateLimiterPolicy<string>
{
    /// <summary>The policy name the write routes require.</summary>
    public const string PolicyName = "press-write";

    /// <summary>Requests admitted back to back.</summary>
    public const int TokenLimit = 30;

    /// <summary>Tokens restored per second.</summary>
    public const int TokensPerSecond = 1;

    /// <summary>The <c>Retry-After</c> used when the limiter cannot say.</summary>
    public const int FallbackRetryAfterSeconds = 5;

    /// <summary>The readable 429 detail.</summary>
    public const string RateLimitedMessage = "You're saving faster than the press room allows. Wait a few seconds, then try again.";

    /// <inheritdoc />
    public Func<OnRejectedContext, CancellationToken, ValueTask>? OnRejected => OnRejectedAsync;

    /// <inheritdoc />
    public RateLimitPartition<string> GetPartition(HttpContext httpContext)
    {
        ArgumentNullException.ThrowIfNull(httpContext);

        return RateLimitPartition.GetTokenBucketLimiter(
            MediaUploadRateLimiterPolicy.PartitionKeyFor(httpContext),
            _ => new TokenBucketRateLimiterOptions
            {
                TokenLimit = TokenLimit,
                TokensPerPeriod = TokensPerSecond,
                ReplenishmentPeriod = TimeSpan.FromSeconds(1),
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

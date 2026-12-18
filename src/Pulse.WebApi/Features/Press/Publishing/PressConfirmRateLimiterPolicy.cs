namespace Pulse.WebApi.Features.Press.Publishing;

using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Press.Authoring;

/// <summary>
/// The <c>press-confirm</c> rate-limit policy (NFR-009, press-room story 05 cold review S-3): ONE token bucket per ACCOUNT for
/// the five confirm verbs (publish, schedule, unschedule, revise, cross-post preview), separate from the autosave's
/// <c>press-write</c> bucket so a burst of autosaves can never 429 a publish. A human confirms rarely, so the bucket is small
/// (a burst of <see cref="TokenLimit"/>, then one token every <see cref="ReplenishmentSeconds"/> seconds), keyed like the
/// media upload limit (the stable account, never the session or the IP). A rejection is <c>429</c> ProblemDetails with
/// <c>Retry-After</c>.
/// </summary>
public sealed class PressConfirmRateLimiterPolicy : IRateLimiterPolicy<string>
{
    /// <summary>The policy name the confirm routes require.</summary>
    public const string PolicyName = "press-confirm";

    /// <summary>Requests admitted back to back.</summary>
    public const int TokenLimit = 10;

    /// <summary>Seconds per restored token.</summary>
    public const int ReplenishmentSeconds = 2;

    /// <summary>The readable 429 detail.</summary>
    public const string RateLimitedMessage = "You're publishing faster than the press room allows. Wait a few seconds, then try again.";

    /// <inheritdoc />
    public Func<OnRejectedContext, CancellationToken, ValueTask>? OnRejected =>
        (context, _) => PressWriteRateLimiterPolicy.RejectAsync(context, RateLimitedMessage);

    /// <inheritdoc />
    public RateLimitPartition<string> GetPartition(HttpContext httpContext)
    {
        ArgumentNullException.ThrowIfNull(httpContext);

        return RateLimitPartition.GetTokenBucketLimiter(
            MediaUploadRateLimiterPolicy.PartitionKeyFor(httpContext),
            _ => new TokenBucketRateLimiterOptions
            {
                TokenLimit = TokenLimit,
                TokensPerPeriod = 1,
                ReplenishmentPeriod = TimeSpan.FromSeconds(ReplenishmentSeconds),
                QueueLimit = 0,
                AutoReplenishment = true,
            });
    }
}

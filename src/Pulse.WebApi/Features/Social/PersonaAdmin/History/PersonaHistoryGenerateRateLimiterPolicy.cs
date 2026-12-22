namespace Pulse.WebApi.Features.Social.PersonaAdmin.History;

using System.Globalization;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;
using Pulse.WebApi.Features.Media;

/// <summary>
/// The <c>persona-history-generate</c> rate-limit policy (persona-management 04): a fixed window of
/// <see cref="PermitsPerMinute"/> draft generations per minute per STAFF USER, keyed like the other staff policies
/// (<see cref="MediaUploadRateLimiterPolicy.PartitionKeyFor"/>). Each request may make several paid provider calls, so
/// it has its own bucket. A rejection is <c>429</c> ProblemDetails with a readable <c>detail</c> and <c>Retry-After</c>.
/// </summary>
public sealed class PersonaHistoryGenerateRateLimiterPolicy : IRateLimiterPolicy<string>
{
    /// <summary>The policy name the generate route requires.</summary>
    public const string PolicyName = "persona-history-generate";

    /// <summary>Generations admitted per staff user per minute.</summary>
    public const int PermitsPerMinute = 10;

    /// <summary>The <c>Retry-After</c> used when the lease carries none.</summary>
    public const int FallbackRetryAfterSeconds = 60;

    /// <summary>The readable 429 detail.</summary>
    public const string RateLimitedMessage =
        "You're generating posts faster than the console allows. Wait a minute, then try again.";

    /// <inheritdoc />
    public Func<OnRejectedContext, CancellationToken, ValueTask>? OnRejected => OnRejectedAsync;

    /// <inheritdoc />
    public RateLimitPartition<string> GetPartition(HttpContext httpContext)
    {
        ArgumentNullException.ThrowIfNull(httpContext);

        return RateLimitPartition.GetFixedWindowLimiter(
            MediaUploadRateLimiterPolicy.PartitionKeyFor(httpContext),
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = PermitsPerMinute,
                Window = TimeSpan.FromMinutes(1),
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

namespace Pulse.WebApi.Features.Social;

using System.Globalization;

/// <summary>
/// One page of a newest-first post read: how many posts, and the post they come after (feeds-discovery/08, #345). The
/// cursor is the last post already held, as <c>(scenarioTime, id)</c>; scenario time only, never wall clock (COR-053).
/// It names a position, not a scope: the exercise always comes from the session (COR-001).
/// </summary>
/// <param name="Take">The most posts to return.</param>
/// <param name="Before">The cursor's scenario instant, or <c>null</c> for the newest page.</param>
/// <param name="BeforeId">
/// The cursor's post id, or <c>null</c>. With it the page also holds posts at the same instant that sort after it;
/// without it the page is strictly older than <paramref name="Before"/>.
/// </param>
public sealed record PostPageCursor(int Take, DateTimeOffset? Before = null, Guid? BeforeId = null)
{
    /// <summary>The 400 for a <c>before</c> that is not an ISO-8601 instant.</summary>
    public const string BeforeInvalid = "before must be an ISO-8601 instant.";

    /// <summary>The 400 for a <c>beforeId</c> that is not a GUID, or one sent without <c>before</c>.</summary>
    public const string BeforeIdInvalid = "beforeId must be a post id (a GUID) and needs before.";

    /// <summary>The 400 for a <c>take</c> outside 1..<paramref name="maxTake"/>.</summary>
    /// <param name="maxTake">The endpoint's largest page.</param>
    /// <returns>The message.</returns>
    public static string TakeInvalid(int maxTake) =>
        string.Create(CultureInfo.InvariantCulture, $"take must be a whole number from 1 to {maxTake}.");

    /// <summary>Parses the three query parameters. Returns the 400 message, or <c>null</c> when they are valid.</summary>
    /// <param name="before">The raw <c>before</c>.</param>
    /// <param name="beforeId">The raw <c>beforeId</c>.</param>
    /// <param name="take">The raw <c>take</c>.</param>
    /// <param name="defaultTake">The page size when <paramref name="take"/> is absent.</param>
    /// <param name="maxTake">The largest page size accepted.</param>
    /// <param name="page">The parsed page (the default page when the result is an error).</param>
    /// <returns>The error message, or <c>null</c>.</returns>
    public static string? TryParse(
        string? before, string? beforeId, string? take, int defaultTake, int maxTake, out PostPageCursor page)
    {
        page = new PostPageCursor(defaultTake);

        DateTimeOffset? instant = null;
        if (before is not null)
        {
            if (!DateTimeOffset.TryParse(
                    before, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var parsedBefore))
            {
                return BeforeInvalid;
            }

            instant = parsedBefore;
        }

        Guid? id = null;
        if (beforeId is not null)
        {
            if (instant is null || !Guid.TryParse(beforeId, out var parsedId))
            {
                return BeforeIdInvalid;
            }

            id = parsedId;
        }

        var size = defaultTake;
        if (take is not null
            && (!int.TryParse(take, NumberStyles.None, CultureInfo.InvariantCulture, out size)
                || size < 1
                || size > maxTake))
        {
            return TakeInvalid(maxTake);
        }

        page = new PostPageCursor(size, instant, id);
        return null;
    }
}

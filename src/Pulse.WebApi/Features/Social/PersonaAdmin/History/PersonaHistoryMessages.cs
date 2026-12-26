namespace Pulse.WebApi.Features.Social.PersonaAdmin.History;

using System.Globalization;

/// <summary>
/// Every refusal text of the persona history routes (persona-management 04, #56). The lifecycle, archived, time-limit
/// and no-provider texts are the contract's (build decisions 2026-12-17); the rest are body-validation texts.
/// </summary>
public static class PersonaHistoryMessages
{
    /// <summary>409: the exercise is not in build or staged.</summary>
    public const string LifecycleClosed = "Backdated history can be added while the exercise is in build or staged.";

    /// <summary>409: the persona is archived.</summary>
    public const string PersonaArchived = "This persona is archived. Restore it before adding history.";

    /// <summary>503: no generation provider is configured.</summary>
    public const string GenerationUnavailable = "AI generation isn't set up for this environment.";

    /// <summary>503: the organization or the exercise has live AI switched off (autonomy-safety story 08).</summary>
    public const string LiveAiOff = "AI is turned off for this exercise or its organization.";

    /// <summary>503: the generation provider failed (an outage, timeout or refusal); the fault itself is never echoed.</summary>
    public const string GenerationFailed = "AI generation failed. Try again in a minute.";

    /// <summary>400: the add body is not a JSON object with an items array.</summary>
    public const string AddBodyInvalid = "The body must be a JSON object with an items array.";

    /// <summary>400: the items array is empty or too long.</summary>
    public const string ItemCountInvalid = "items must hold between 1 and 50 posts.";

    /// <summary>400: the body is larger than the history routes read.</summary>
    public const string BodyTooLarge = "The request body is too large.";

    /// <summary>400: the generate body is not a JSON object.</summary>
    public const string GenerateBodyInvalid = "The body must be a JSON object.";

    /// <summary>400: count outside 1..20.</summary>
    public const string CountInvalid = "count must be a whole number from 1 to 20.";

    /// <summary>400: the day window is not 0 &lt; toDaysAgo &lt; fromDaysAgo ≤ 730.</summary>
    public const string WindowInvalid =
        "fromDaysAgo and toDaysAgo must be whole numbers with 0 < toDaysAgo < fromDaysAgo ≤ 730.";

    /// <summary>400: brief longer than 500 characters.</summary>
    public const string BriefTooLong = "brief must be at most 500 characters.";

    /// <summary>400: brief present but not a string.</summary>
    public const string BriefInvalid = "brief must be a string.";

    /// <summary>The <c>note</c> when every generated draft was refused by the checks.</summary>
    public const string NoteNoDrafts =
        "The AI didn't produce any posts that passed the safety and variety checks. Try again, or change the brief.";

    /// <summary>The <c>note</c> when some drafts were refused (or duplicated) and fewer came back than asked.</summary>
    /// <param name="returned">How many drafts came back.</param>
    /// <param name="requested">How many were asked for.</param>
    /// <returns>The note.</returns>
    public static string NoteFewerDrafts(int returned, int requested) => string.Format(
        CultureInfo.InvariantCulture,
        "Only {0} of the {1} posts passed the safety and variety checks. Generate again for more.",
        returned,
        requested);

    /// <summary>400 for one item: prefixes <paramref name="message"/> with the 1-based item number.</summary>
    /// <param name="index">The 0-based item index.</param>
    /// <param name="message">The item's own refusal.</param>
    /// <returns>"Item {n}: {message}".</returns>
    public static string ForItem(int index, string message) =>
        string.Create(CultureInfo.InvariantCulture, $"Item {index + 1}: {message}");

    /// <summary>The item refusal for a non-object item.</summary>
    public const string ItemNotObject = "must be an object with text and scenarioTime.";

    /// <summary>The item refusal for missing or blank text.</summary>
    public const string ItemTextRequired = "text is required.";

    /// <summary>The item refusal for a missing or unparseable time.</summary>
    public const string ItemTimeInvalid = "scenarioTime must be an ISO-8601 instant.";

    /// <summary>The item refusal for an engagement baseline that is not an object of whole numbers.</summary>
    public const string ItemBaselineInvalid = "engagementBaseline values must be between 0 and 1000000.";

    /// <summary>
    /// 400 for an item at or after the limit: "Item {n}: the time must be before {limit} (scenario time)." The limit is
    /// shown in the exercise time zone, to the minute.
    /// </summary>
    /// <param name="index">The 0-based item index.</param>
    /// <param name="limit">The limit instant.</param>
    /// <param name="zone">The exercise time zone.</param>
    /// <returns>The message.</returns>
    public static string TimeNotBeforeLimit(int index, DateTimeOffset limit, TimeZoneInfo zone)
    {
        ArgumentNullException.ThrowIfNull(zone);
        var local = TimeZoneInfo.ConvertTime(limit, zone);
        return ForItem(
            index,
            string.Create(CultureInfo.InvariantCulture, $"the time must be before {local:yyyy-MM-dd HH:mm} (scenario time)."));
    }
}

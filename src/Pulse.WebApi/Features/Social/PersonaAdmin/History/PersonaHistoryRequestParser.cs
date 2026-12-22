namespace Pulse.WebApi.Features.Social.PersonaAdmin.History;

using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using System.Text.Json;

/// <summary>One backdated post to add (persona-management 04).</summary>
/// <param name="Text">The raw text (the ingest funnel sanitizes it).</param>
/// <param name="ScenarioTime">The backdated scenario instant.</param>
/// <param name="EngagementBaseline">The optional seeded baseline (the ingest rules apply).</param>
public sealed record PersonaHistoryItem(string Text, DateTimeOffset ScenarioTime, EngagementBaselineRequest? EngagementBaseline);

/// <summary>A validated draft-generation request (persona-management 04).</summary>
/// <param name="Count">How many drafts (1..20).</param>
/// <param name="FromDaysAgo">The window's far edge, in days before the limit.</param>
/// <param name="ToDaysAgo">The window's near edge, in days before the limit (0 &lt; to &lt; from ≤ 730).</param>
/// <param name="Brief">The optional planner direction (raw, at most 500 characters after sanitizing).</param>
public sealed record PersonaHistoryGenerateRequest(int Count, int FromDaysAgo, int ToDaysAgo, string? Brief);

/// <summary>
/// Parses the two persona history bodies. Pure: no DI, no database. Unknown properties are ignored. Every refusal is one
/// of <see cref="PersonaHistoryMessages"/>; an item refusal names the item (1-based).
/// </summary>
public static class PersonaHistoryRequestParser
{
    /// <summary>The most posts one add request may carry.</summary>
    public const int MaxItems = 50;

    /// <summary>The fewest drafts one generate request may ask for.</summary>
    public const int MinCount = 1;

    /// <summary>The most drafts one generate request may ask for.</summary>
    public const int MaxCount = 20;

    /// <summary>The furthest back a generate window may start, in days.</summary>
    public const int MaxDaysAgo = 730;

    /// <summary>The longest brief, in characters, after sanitizing.</summary>
    public const int MaxBriefLength = 500;

    /// <summary>Parses <c>{ items: [{ text, scenarioTime, engagementBaseline? }] }</c>.</summary>
    /// <param name="root">The parsed body.</param>
    /// <param name="items">The items, when valid.</param>
    /// <param name="error">The refusal, when invalid.</param>
    /// <returns><c>true</c> when the body is valid.</returns>
    public static bool TryParseAdd(
        JsonElement root,
        [NotNullWhen(true)] out IReadOnlyList<PersonaHistoryItem>? items,
        [NotNullWhen(false)] out string? error)
    {
        items = null;
        if (root.ValueKind != JsonValueKind.Object
            || !root.TryGetProperty("items", out var array)
            || array.ValueKind != JsonValueKind.Array)
        {
            error = PersonaHistoryMessages.AddBodyInvalid;
            return false;
        }

        var count = array.GetArrayLength();
        if (count is < 1 or > MaxItems)
        {
            error = PersonaHistoryMessages.ItemCountInvalid;
            return false;
        }

        var parsed = new List<PersonaHistoryItem>(count);
        var index = 0;
        foreach (var element in array.EnumerateArray())
        {
            if (!TryParseItem(element, out var item, out var itemError))
            {
                error = PersonaHistoryMessages.ForItem(index, itemError);
                return false;
            }

            parsed.Add(item);
            index++;
        }

        items = parsed;
        error = null;
        return true;
    }

    /// <summary>Parses <c>{ count, fromDaysAgo, toDaysAgo, brief? }</c>.</summary>
    /// <param name="root">The parsed body.</param>
    /// <param name="request">The request, when valid.</param>
    /// <param name="error">The refusal, when invalid.</param>
    /// <returns><c>true</c> when the body is valid.</returns>
    public static bool TryParseGenerate(
        JsonElement root,
        [NotNullWhen(true)] out PersonaHistoryGenerateRequest? request,
        [NotNullWhen(false)] out string? error)
    {
        request = null;
        if (root.ValueKind != JsonValueKind.Object)
        {
            error = PersonaHistoryMessages.GenerateBodyInvalid;
            return false;
        }

        if (!TryReadInt(root, "count", out var count) || count is < MinCount or > MaxCount)
        {
            error = PersonaHistoryMessages.CountInvalid;
            return false;
        }

        if (!TryReadInt(root, "fromDaysAgo", out var from)
            || !TryReadInt(root, "toDaysAgo", out var to)
            || to <= 0
            || to >= from
            || from > MaxDaysAgo)
        {
            error = PersonaHistoryMessages.WindowInvalid;
            return false;
        }

        string? brief = null;
        if (root.TryGetProperty("brief", out var briefElement) && briefElement.ValueKind != JsonValueKind.Null)
        {
            if (briefElement.ValueKind != JsonValueKind.String)
            {
                error = PersonaHistoryMessages.BriefInvalid;
                return false;
            }

            var raw = briefElement.GetString()!;

            // DoS guard before the sanitizer runs, then the limit on what would be used.
            if (raw.Length > 4 * MaxBriefLength)
            {
                error = PersonaHistoryMessages.BriefTooLong;
                return false;
            }

            var sanitized = PostSanitizer.Sanitize(raw).Trim();
            if (sanitized.Length > MaxBriefLength)
            {
                error = PersonaHistoryMessages.BriefTooLong;
                return false;
            }

            brief = sanitized.Length == 0 ? null : sanitized;
        }

        request = new PersonaHistoryGenerateRequest(count, from, to, brief);
        error = null;
        return true;
    }

    private static bool TryParseItem(
        JsonElement element,
        [NotNullWhen(true)] out PersonaHistoryItem? item,
        [NotNullWhen(false)] out string? error)
    {
        item = null;
        if (element.ValueKind != JsonValueKind.Object)
        {
            error = PersonaHistoryMessages.ItemNotObject;
            return false;
        }

        if (!element.TryGetProperty("text", out var textElement) || textElement.ValueKind != JsonValueKind.String)
        {
            error = PersonaHistoryMessages.ItemTextRequired;
            return false;
        }

        if (!element.TryGetProperty("scenarioTime", out var timeElement)
            || timeElement.ValueKind != JsonValueKind.String
            || !DateTimeOffset.TryParse(
                timeElement.GetString(),
                CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal,
                out var scenarioTime))
        {
            error = PersonaHistoryMessages.ItemTimeInvalid;
            return false;
        }

        EngagementBaselineRequest? baseline = null;
        if (element.TryGetProperty("engagementBaseline", out var baselineElement)
            && baselineElement.ValueKind != JsonValueKind.Null)
        {
            if (baselineElement.ValueKind != JsonValueKind.Object
                || !TryReadOptionalInt(baselineElement, "like", out var like)
                || !TryReadOptionalInt(baselineElement, "repost", out var repost)
                || !TryReadOptionalInt(baselineElement, "reply", out var reply))
            {
                error = PersonaHistoryMessages.ItemBaselineInvalid;
                return false;
            }

            baseline = new EngagementBaselineRequest(like, repost, reply);
        }

        item = new PersonaHistoryItem(textElement.GetString()!, scenarioTime, baseline);
        error = null;
        return true;
    }

    private static bool TryReadInt(JsonElement root, string name, out int value)
    {
        value = 0;
        return root.TryGetProperty(name, out var element)
            && element.ValueKind == JsonValueKind.Number
            && element.TryGetInt32(out value);
    }

    private static bool TryReadOptionalInt(JsonElement root, string name, out int? value)
    {
        value = null;
        if (!root.TryGetProperty(name, out var element) || element.ValueKind == JsonValueKind.Null)
        {
            return true;
        }

        if (element.ValueKind == JsonValueKind.Number && element.TryGetInt32(out var parsed))
        {
            value = parsed;
            return true;
        }

        return false;
    }
}

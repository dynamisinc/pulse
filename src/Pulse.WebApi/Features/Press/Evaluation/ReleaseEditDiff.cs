namespace Pulse.WebApi.Features.Press.Evaluation;

using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;

/// <summary>
/// The "what changed" of the edit timeline (press-room story 12, #748; PRS-004). A <see cref="ContentItemRevision"/>'s
/// <c>SnapshotJson</c> holds the release's fields BEFORE that revision (F04), so revision <c>n</c> changed
/// <c>snapshot(n)</c> into <c>snapshot(n + 1)</c>, and the last revision changed its snapshot into the release as it is now
/// (<see cref="CurrentSnapshot"/>, built in F04's snapshot shape). Pure functions over JSON; no I/O.
/// </summary>
public static partial class ReleaseEditDiff
{
    /// <summary>
    /// The snapshot keys never reported as changed: <c>slug</c> follows the headline and the payload's <c>org</c> follows
    /// <c>orgPersonaId</c> (both server-derived).
    /// </summary>
    private static readonly HashSet<string> DerivedKeys = new(StringComparer.Ordinal) { "slug", "org" };

    private static readonly JsonSerializerOptions SnapshotOptions = new(JsonSerializerDefaults.Web);

    /// <summary>Parses a stored snapshot, or an empty object when it is unreadable.</summary>
    /// <param name="snapshotJson">The stored snapshot.</param>
    /// <returns>The snapshot object.</returns>
    public static JsonObject Parse(string? snapshotJson)
    {
        if (string.IsNullOrWhiteSpace(snapshotJson))
        {
            return [];
        }

        try
        {
            return JsonNode.Parse(snapshotJson) as JsonObject ?? [];
        }
        catch (JsonException)
        {
            return [];
        }
    }

    /// <summary>The release as it is now, in F04's snapshot shape (so it compares with the last revision's snapshot).</summary>
    /// <param name="item">The release.</param>
    /// <param name="media">Its live media rows, in sort order.</param>
    /// <returns>The snapshot object.</returns>
    public static JsonObject CurrentSnapshot(ContentItem item, IEnumerable<ContentItemMedia> media)
    {
        ArgumentNullException.ThrowIfNull(item);
        ArgumentNullException.ThrowIfNull(media);

        JsonNode? payload;
        try
        {
            payload = JsonNode.Parse(item.PayloadJson);
        }
        catch (JsonException)
        {
            payload = null;
        }

        var node = JsonSerializer.SerializeToNode(
            new
            {
                outletId = item.OutletId,
                slug = item.Slug,
                headline = item.Headline,
                dek = item.Dek,
                kicker = item.Kicker,
                category = item.Category,
                bylineName = item.BylineName,
                bylinePersonaId = item.BylinePersonaId,
                bodyHtml = item.BodyHtml,
                heroMediaId = item.HeroMediaId,
                media = media.Select(row => new { mediaId = row.MediaAssetId, role = row.Role, alt = row.Alt }).ToList(),
                payload,
                background = item.Background,
                featuredRank = item.FeaturedRank,
            },
            SnapshotOptions);
        return node as JsonObject ?? [];
    }

    /// <summary>Summarizes the change from <paramref name="before"/> to <paramref name="after"/>.</summary>
    /// <param name="before">The fields before.</param>
    /// <param name="after">The fields after.</param>
    /// <returns>The body-text length delta and the changed fields (top-level keys, and the payload's keys by name).</returns>
    public static ReleaseChangeSummaryDto Summarize(JsonObject before, JsonObject after)
    {
        ArgumentNullException.ThrowIfNull(before);
        ArgumentNullException.ThrowIfNull(after);

        var lengthBefore = TextLength(StringOf(before, "bodyHtml"));
        var lengthAfter = TextLength(StringOf(after, "bodyHtml"));
        return new ReleaseChangeSummaryDto
        {
            TextLengthBefore = lengthBefore,
            TextLengthAfter = lengthAfter,
            TextLengthDelta = lengthAfter - lengthBefore,
            ChangedFields = ChangedFields(before, after),
        };
    }

    /// <summary>Whether a snapshot carries an attached PDF (<c>payload.document.mediaId</c>).</summary>
    /// <param name="snapshot">The snapshot.</param>
    /// <returns>True when a document is attached.</returns>
    public static bool HasDocument(JsonObject snapshot)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        return snapshot["payload"] is JsonObject payload
            && payload["document"] is JsonObject document
            && document["mediaId"] is JsonValue mediaId
            && mediaId.GetValueKind() == JsonValueKind.String
            && !string.IsNullOrWhiteSpace(mediaId.GetValue<string>());
    }

    /// <summary>The plain-text length of a sanitized HTML body (tags stripped, entities decoded, whitespace collapsed).</summary>
    /// <param name="html">The body.</param>
    /// <returns>The length in characters.</returns>
    public static int TextLength(string? html)
    {
        if (string.IsNullOrEmpty(html))
        {
            return 0;
        }

        var text = WebUtility.HtmlDecode(Tag().Replace(html, " "));
        return Whitespace().Replace(text, " ").Trim().Length;
    }

    private static List<string> ChangedFields(JsonObject before, JsonObject after)
    {
        var changed = new List<string>();
        foreach (var key in Keys(before, after))
        {
            if (DerivedKeys.Contains(key))
            {
                continue;
            }

            if (key == "payload" && before[key] is JsonObject beforePayload && after[key] is JsonObject afterPayload)
            {
                changed.AddRange(Keys(beforePayload, afterPayload)
                    .Where(k => !DerivedKeys.Contains(k) && !JsonNode.DeepEquals(beforePayload[k], afterPayload[k])));
                continue;
            }

            if (key == "media")
            {
                // The funnel derives one attachment row from payload.document (#1032), which is diffed above: comparing it here
                // would report a PDF attach twice, and a pre-fix release's healing save (the row appearing, nothing else) as a
                // change. Only THAT row is dropped: any other attachment row (an image a staff, inject or engine writer attached)
                // is a real media change.
                if (!JsonNode.DeepEquals(
                    MediaWithoutDerivedDocument(before[key], DocumentMediaId(before)),
                    MediaWithoutDerivedDocument(after[key], DocumentMediaId(after))))
                {
                    changed.Add(key);
                }

                continue;
            }

            if (!JsonNode.DeepEquals(before[key], after[key]))
            {
                changed.Add(key);
            }
        }

        return changed;
    }

    /// <summary>
    /// The snapshot's <c>media</c> rows without the one the funnel derived from <paramref name="documentMediaId"/> (role
    /// <c>attachment</c> and that media id); absent media reads as none.
    /// </summary>
    private static JsonArray MediaWithoutDerivedDocument(JsonNode? media, Guid? documentMediaId)
    {
        var rows = new JsonArray();
        if (media is not JsonArray array)
        {
            return rows;
        }

        foreach (var row in array)
        {
            if (documentMediaId is { } document
                && row is JsonObject obj
                && obj["role"] is JsonValue role
                && role.GetValueKind() == JsonValueKind.String
                && role.GetValue<string>() == ChannelVocabulary.MediaRoleAttachment
                && obj["mediaId"] is JsonValue id
                && id.GetValueKind() == JsonValueKind.String
                && Guid.TryParse(id.GetValue<string>(), out var rowMediaId)
                && rowMediaId == document)
            {
                continue;
            }

            rows.Add(row?.DeepClone());
        }

        return rows;
    }

    /// <summary>The snapshot's <c>payload.document.mediaId</c>, or null when it has no readable one.</summary>
    private static Guid? DocumentMediaId(JsonObject snapshot) =>
        snapshot["payload"] is JsonObject payload
            && payload["document"] is JsonObject document
            && document["mediaId"] is JsonValue mediaId
            && mediaId.GetValueKind() == JsonValueKind.String
            && Guid.TryParse(mediaId.GetValue<string>(), out var id)
            ? id
            : null;

    private static IEnumerable<string> Keys(JsonObject before, JsonObject after) =>
        before.Select(p => p.Key).Concat(after.Select(p => p.Key)).Distinct(StringComparer.Ordinal);

    private static string? StringOf(JsonObject snapshot, string key) =>
        snapshot[key] is JsonValue value && value.GetValueKind() == JsonValueKind.String ? value.GetValue<string>() : null;

    [GeneratedRegex("<[^>]*>", RegexOptions.CultureInvariant)]
    private static partial Regex Tag();

    [GeneratedRegex(@"\s+", RegexOptions.CultureInvariant)]
    private static partial Regex Whitespace();
}

namespace Pulse.WebApi.Features.Press.Approval;

using System.Net;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Kind;

/// <summary>
/// The structured draft diff an approver reviews (press-room story 06; D4-007, story 10): headline, dateline, contact and
/// attachment changes, and the body as runs of removed / added / equal plain text. Computed server-side from two content
/// snapshots in the <c>ContentItemRevision</c> shape. Pure.
/// </summary>
/// <remarks>
/// The body diff is a word-level longest-common-subsequence over the plain text (tags stripped, block ends as line breaks,
/// entities decoded), after trimming the common prefix and suffix. When the changed middle is too large to diff in bounds
/// (<see cref="MaxCells"/>) it is reported as one removed run and one added run: correct, only coarser.
/// </remarks>
public static partial class ReleaseDiff
{
    /// <summary>The largest LCS table (changed tokens before x after) diffed word by word.</summary>
    public const int MaxCells = 2_500_000;

    private static readonly string[] ContactFields = ["name", "title", "phone", "email"];

    /// <summary>The diff of <paramref name="current"/> against <paramref name="baseline"/> (both snapshot JSON).</summary>
    /// <param name="baseline">The baseline snapshot.</param>
    /// <param name="current">The current snapshot.</param>
    /// <param name="baselineRef">What the baseline is.</param>
    /// <returns>The diff.</returns>
    public static PressReleaseDiffDto Compute(string baseline, string current, PressDiffBaselineDto baselineRef)
    {
        ArgumentNullException.ThrowIfNull(baseline);
        ArgumentNullException.ThrowIfNull(current);
        ArgumentNullException.ThrowIfNull(baselineRef);

        var before = Read(baseline);
        var after = Read(current);

        var contact = ContactFields
            .Select(field => new PressContactChangeDto { Field = field, Before = before.Contact(field), After = after.Contact(field) })
            .Where(change => !string.Equals(change.Before, change.After, StringComparison.Ordinal))
            .ToList();

        var beforeText = PlainText(before.BodyHtml);
        var afterText = PlainText(after.BodyHtml);
        var bodyChanged = !string.Equals(beforeText, afterText, StringComparison.Ordinal);

        return new PressReleaseDiffDto
        {
            Baseline = baselineRef,
            Headline = Change(before.Headline, after.Headline),
            Dateline = Change(before.Dateline, after.Dateline),
            Contact = contact,
            Document = before.Document?.MediaId == after.Document?.MediaId
                ? null
                : new PressDocumentChangeDto { Before = before.Document, After = after.Document },
            BodyChanged = bodyChanged,
            Body = Runs(beforeText, afterText),
        };
    }

    /// <summary>The body as diff runs (merged, in reading order).</summary>
    /// <param name="before">The baseline plain text.</param>
    /// <param name="after">The current plain text.</param>
    /// <returns>The runs; empty when both are empty.</returns>
    public static IReadOnlyList<PressDiffRunDto> Runs(string before, string after)
    {
        ArgumentNullException.ThrowIfNull(before);
        ArgumentNullException.ThrowIfNull(after);

        var a = Tokens(before);
        var b = Tokens(after);
        var prefix = 0;
        while (prefix < a.Count && prefix < b.Count && string.Equals(a[prefix], b[prefix], StringComparison.Ordinal))
        {
            prefix++;
        }

        var suffix = 0;
        while (suffix < a.Count - prefix && suffix < b.Count - prefix
            && string.Equals(a[a.Count - 1 - suffix], b[b.Count - 1 - suffix], StringComparison.Ordinal))
        {
            suffix++;
        }

        var ops = new List<(string Op, string Text)>();
        ops.AddRange(a.Take(prefix).Select(t => (PressApprovalVocabulary.DiffEqual, t)));
        ops.AddRange(Middle(a.Skip(prefix).Take(a.Count - prefix - suffix).ToList(), b.Skip(prefix).Take(b.Count - prefix - suffix).ToList()));
        ops.AddRange(a.Skip(a.Count - suffix).Select(t => (PressApprovalVocabulary.DiffEqual, t)));

        var runs = new List<PressDiffRunDto>();
        foreach (var (op, text) in ops)
        {
            if (runs.Count > 0 && runs[^1].Op == op)
            {
                runs[^1] = runs[^1] with { Text = runs[^1].Text + text };
            }
            else
            {
                runs.Add(new PressDiffRunDto { Op = op, Text = text });
            }
        }

        return runs;
    }

    /// <summary>The plain text of a sanitized body: block ends become line breaks, tags go, entities decode.</summary>
    /// <param name="html">The sanitized HTML, or null.</param>
    /// <returns>The text, trimmed.</returns>
    public static string PlainText(string? html)
    {
        if (string.IsNullOrWhiteSpace(html))
        {
            return string.Empty;
        }

        var text = BlockEnd().Replace(html, "\n");
        text = AnyTag().Replace(text, string.Empty);
        text = WebUtility.HtmlDecode(text);
        text = HorizontalSpace().Replace(text, " ");
        text = BlankLines().Replace(text, "\n");
        return text.Trim();
    }

    private static PressTextChangeDto? Change(string? before, string? after)
    {
        var b = string.IsNullOrEmpty(before) ? null : before;
        var a = string.IsNullOrEmpty(after) ? null : after;
        return string.Equals(b, a, StringComparison.Ordinal) ? null : new PressTextChangeDto { Before = b, After = a };
    }

    /// <summary>Words with their trailing whitespace, so concatenating the tokens rebuilds the text exactly.</summary>
    private static List<string> Tokens(string text)
    {
        var tokens = new List<string>();
        var start = 0;
        var i = 0;
        while (i < text.Length)
        {
            while (i < text.Length && !char.IsWhiteSpace(text[i]))
            {
                i++;
            }

            while (i < text.Length && char.IsWhiteSpace(text[i]))
            {
                i++;
            }

            tokens.Add(text[start..i]);
            start = i;
        }

        return tokens;
    }

    private static IEnumerable<(string Op, string Text)> Middle(List<string> a, List<string> b)
    {
        if (a.Count == 0)
        {
            return b.Select(t => (PressApprovalVocabulary.DiffAdded, t));
        }

        if (b.Count == 0)
        {
            return a.Select(t => (PressApprovalVocabulary.DiffRemoved, t));
        }

        if ((long)a.Count * b.Count > MaxCells)
        {
            return
            [
                (PressApprovalVocabulary.DiffRemoved, string.Concat(a)),
                (PressApprovalVocabulary.DiffAdded, string.Concat(b)),
            ];
        }

        // LCS lengths of suffixes: lcs[i, j] = LCS(a[i..], b[j..]). Bounded by MaxCells; values fit a ushort because
        // min(a, b) <= sqrt(MaxCells) < 65536.
        var width = b.Count + 1;
        var lcs = new ushort[(a.Count + 1) * width];
        for (var i = a.Count - 1; i >= 0; i--)
        {
            for (var j = b.Count - 1; j >= 0; j--)
            {
                lcs[(i * width) + j] = string.Equals(a[i], b[j], StringComparison.Ordinal)
                    ? (ushort)(lcs[((i + 1) * width) + j + 1] + 1)
                    : Math.Max(lcs[((i + 1) * width) + j], lcs[(i * width) + j + 1]);
            }
        }

        var ops = new List<(string, string)>(a.Count + b.Count);
        int x = 0, y = 0;
        while (x < a.Count && y < b.Count)
        {
            if (string.Equals(a[x], b[y], StringComparison.Ordinal))
            {
                ops.Add((PressApprovalVocabulary.DiffEqual, a[x]));
                x++;
                y++;
            }
            else if (lcs[((x + 1) * width) + y] >= lcs[(x * width) + y + 1])
            {
                ops.Add((PressApprovalVocabulary.DiffRemoved, a[x]));
                x++;
            }
            else
            {
                ops.Add((PressApprovalVocabulary.DiffAdded, b[y]));
                y++;
            }
        }

        ops.AddRange(a.Skip(x).Select(t => (PressApprovalVocabulary.DiffRemoved, t)));
        ops.AddRange(b.Skip(y).Select(t => (PressApprovalVocabulary.DiffAdded, t)));
        return ops;
    }

    private static SnapshotFields Read(string snapshot)
    {
        JsonObject? root;
        try
        {
            root = JsonNode.Parse(snapshot) as JsonObject;
        }
        catch (System.Text.Json.JsonException)
        {
            root = null;
        }

        var payload = root?["payload"] as JsonObject;
        var release = payload is null ? null : ReleasePayloadReader.Read((JsonObject)payload.DeepClone(), fromStore: true, []);
        return new SnapshotFields(
            Text(root?["headline"]),
            Text(root?["bodyHtml"]),
            release?.Dateline,
            release?.Contact,
            release is null ? null : ReleasePayloadReader.Document(release));
    }

    private static string? Text(JsonNode? node) =>
        node is JsonValue value && value.TryGetValue<string>(out var text) ? text : null;

    [GeneratedRegex(@"<\s*(br\s*/?|/\s*(p|div|li|h[1-6]|tr|blockquote|pre|table|ul|ol))\s*>", RegexOptions.IgnoreCase, 250)]
    private static partial Regex BlockEnd();

    [GeneratedRegex(@"<[^>]*>", RegexOptions.None, 250)]
    private static partial Regex AnyTag();

    [GeneratedRegex(@"[ \t\f\v\u00A0]+", RegexOptions.None, 250)]
    private static partial Regex HorizontalSpace();

    [GeneratedRegex(@"\s*\n\s*", RegexOptions.None, 250)]
    private static partial Regex BlankLines();

    private sealed record SnapshotFields(
        string? Headline, string? BodyHtml, string? Dateline, ReleaseContactDto? ContactBlock, ReleaseDocumentDto? Document)
    {
        public string? Contact(string field)
        {
            var value = field switch
            {
                "name" => ContactBlock?.Name,
                "title" => ContactBlock?.Title,
                "phone" => ContactBlock?.Phone,
                _ => ContactBlock?.Email,
            };
            return string.IsNullOrEmpty(value) ? null : value;
        }
    }
}

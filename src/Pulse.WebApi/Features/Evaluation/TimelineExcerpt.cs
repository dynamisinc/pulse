namespace Pulse.WebApi.Features.Evaluation;

using System.Text;
using Pulse.WebApi.Features.Social;

/// <summary>
/// The plain-text excerpt of a timeline row (evaluation-timeline story 05, NFR-004): tags stripped (never encoded) by the
/// shared <see cref="PostSanitizer"/>, control characters dropped, whitespace runs collapsed to one space, and the result
/// capped at <see cref="MaxLength"/> characters with a trailing ellipsis when cut.
/// </summary>
/// <remarks>
/// The sources are already sanitized on ingest; this is defence in depth, so a stored fragment can never reach the staff
/// timeline as markup. The cut never splits a surrogate pair.
/// </remarks>
public static class TimelineExcerpt
{
    /// <summary>The longest excerpt, in UTF-16 characters, ellipsis included.</summary>
    public const int MaxLength = 500;

    private const char Ellipsis = '\u2026';

    /// <summary>Builds the excerpt of <paramref name="text"/>.</summary>
    /// <param name="text">The stored text, or <c>null</c>.</param>
    /// <returns>The excerpt; empty for null or blank input.</returns>
    public static string From(string? text)
    {
        if (string.IsNullOrWhiteSpace(text))
        {
            return string.Empty;
        }

        var stripped = PostSanitizer.Sanitize(text);
        var builder = new StringBuilder(Math.Min(stripped.Length, MaxLength + 1));
        var pendingSpace = false;
        foreach (var c in stripped)
        {
            if (char.IsWhiteSpace(c) || char.IsControl(c))
            {
                pendingSpace = builder.Length > 0;
                continue;
            }

            if (pendingSpace)
            {
                builder.Append(' ');
                pendingSpace = false;
            }

            builder.Append(c);
            if (builder.Length > MaxLength)
            {
                break;
            }
        }

        if (builder.Length <= MaxLength)
        {
            return builder.ToString();
        }

        var cut = MaxLength - 1;
        if (char.IsHighSurrogate(builder[cut - 1]))
        {
            cut--;
        }

        return string.Concat(builder.ToString(0, cut).TrimEnd(), Ellipsis.ToString());
    }
}

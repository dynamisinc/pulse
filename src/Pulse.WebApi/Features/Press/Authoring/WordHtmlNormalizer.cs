namespace Pulse.WebApi.Features.Press.Authoring;

using System.Text.RegularExpressions;

/// <summary>
/// Renames the presentational tags Word (and older editors) paste into their semantic twins BEFORE the funnel's
/// <c>rich-tables</c> sanitizer runs (press-room story 04): <c>b</c> → <c>strong</c>, <c>i</c> → <c>em</c>,
/// <c>h1</c> → <c>h2</c> (the release page owns the one <c>h1</c>, its headline). Text is never touched. Pure.
/// </summary>
/// <remarks>
/// <b>Not a sanitizer.</b> It only rewrites a tag NAME to an allowlisted one; attributes, scripts and everything else are
/// left for the funnel's sanitizer, which stays authoritative and runs on the result. A rename can therefore never make
/// markup more dangerous: the worst a crafted input can do is turn a stripped <c>b</c> into a kept <c>strong</c>.
/// </remarks>
public static partial class WordHtmlNormalizer
{
    private const int RegexTimeoutMs = 250;

    /// <summary>Renames <c>b</c>/<c>i</c>/<c>h1</c> open and close tags; null in, empty out.</summary>
    /// <param name="html">The untrusted body HTML.</param>
    /// <returns>The body with the three tags renamed.</returns>
    public static string Normalize(string? html)
    {
        if (string.IsNullOrEmpty(html))
        {
            return string.Empty;
        }

        try
        {
            return PresentationalTag().Replace(html, match =>
            {
                var replacement = match.Groups["name"].Value.ToUpperInvariant() switch
                {
                    "B" => "strong",
                    "I" => "em",
                    _ => "h2",
                };
                return $"<{match.Groups["close"].Value}{replacement}";
            });
        }
        catch (RegexMatchTimeoutException)
        {
            // A pathological body is simply not renamed; the sanitizer still runs on it.
            return html;
        }
    }

    // "<b", "</b", "<H1" followed by whitespace, "/" or ">" (so <br>, <img>, <iframe>, <h10> never match). The name must
    // follow "<" or "</" directly, as in a real tag: text such as "x < b and y" is left alone.
    [GeneratedRegex(
        @"<(?<close>/?)(?<name>b|i|h1)(?=[\s/>])",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        RegexTimeoutMs)]
    private static partial Regex PresentationalTag();
}

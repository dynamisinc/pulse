namespace Pulse.WebApi.Features.Identity.GroupLink;

using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using System.Text;

/// <summary>
/// The rules for a name a guest types on the group-link page (easy-login/15). An allowlist: letters and digits of any
/// script, spaces, and <c>. , ' - ( )</c>. That refuses control, zero-width and bidi characters (the gap issue #899
/// describes for staff names), markup, and symbols such as a tick that could pass for a verified badge.
/// </summary>
public static class GuestDisplayName
{
    /// <summary>The shortest accepted name.</summary>
    public const int MinLength = 2;

    /// <summary>The longest accepted name.</summary>
    public const int MaxLength = 50;

    /// <summary>The longest raw value looked at; anything longer is refused unread.</summary>
    public const int MaxRawLength = 400;

    /// <summary>No name was typed.</summary>
    public const string RequiredMessage = "Type your name to join.";

    /// <summary>The name is one character.</summary>
    public const string TooShortMessage = "That name is too short. Use at least 2 letters.";

    /// <summary>The name is too long.</summary>
    public const string TooLongMessage = "That name is too long. Use 50 characters or fewer.";

    /// <summary>The name holds something other than the accepted characters.</summary>
    public const string CharactersMessage = "Use only letters, numbers, spaces, and . , ' - ( ) in your name.";

    private const int MaxMarksInARow = 3;

    /// <summary>Normalises a typed name, or says in plain words why it is refused.</summary>
    /// <param name="raw">The value as typed.</param>
    /// <param name="name">The name to store: compatibility-normalised, trimmed, single-spaced.</param>
    /// <param name="error">The reason it is refused; never quotes the value.</param>
    /// <returns>Whether the name is accepted.</returns>
    public static bool TryNormalize(string? raw, [NotNullWhen(true)] out string? name, [NotNullWhen(false)] out string? error)
    {
        name = null;
        error = null;

        if (string.IsNullOrWhiteSpace(raw))
        {
            error = RequiredMessage;
            return false;
        }

        if (raw.Length > MaxRawLength)
        {
            error = TooLongMessage;
            return false;
        }

        string folded;
        try
        {
            // Compatibility form: full-width and styled letters become the plain ones they look like.
            folded = raw.Trim().Normalize(NormalizationForm.FormKC);
        }
        catch (ArgumentException)
        {
            // Half of a surrogate pair: not text.
            error = CharactersMessage;
            return false;
        }

        var builder = new StringBuilder(folded.Length);
        var hasLetter = false;
        var latin = false;
        var latinLookalike = false;
        var marks = 0;
        var pendingSpace = false;

        foreach (var rune in folded.EnumerateRunes())
        {
            var category = Rune.GetUnicodeCategory(rune);
            if (category == UnicodeCategory.SpaceSeparator)
            {
                pendingSpace = builder.Length > 0;
                marks = 0;
                continue;
            }

            var isMark = category is UnicodeCategory.NonSpacingMark or UnicodeCategory.SpacingCombiningMark;
            var isLetter = category is UnicodeCategory.UppercaseLetter or UnicodeCategory.LowercaseLetter
                or UnicodeCategory.TitlecaseLetter or UnicodeCategory.ModifierLetter or UnicodeCategory.OtherLetter;
            var punctuation = Punctuation(rune.Value);

            marks = isMark ? marks + 1 : 0;
            if (IsInvisible(rune.Value)
                || !(isLetter || isMark || category == UnicodeCategory.DecimalDigitNumber || punctuation != '\0')
                || (isMark && (builder.Length == 0 || pendingSpace || marks > MaxMarksInARow)))
            {
                error = CharactersMessage;
                return false;
            }

            hasLetter |= isLetter;
            latin |= isLetter && (rune.Value < 0x250 || rune.Value is >= 0x1E00 and <= 0x1EFF);
            latinLookalike |= isLetter && rune.Value is >= 0x370 and <= 0x52F;

            if (pendingSpace)
            {
                builder.Append(' ');
                pendingSpace = false;
            }

            if (punctuation != '\0')
            {
                builder.Append(punctuation);
            }
            else
            {
                builder.Append(rune.ToString());
            }
        }

        // Greek or Cyrillic letters inside a Latin name are how a name is made to pass for another one.
        if (!hasLetter || (latin && latinLookalike))
        {
            error = CharactersMessage;
            return false;
        }

        if (builder.Length is < MinLength or > MaxLength)
        {
            error = builder.Length < MinLength ? TooShortMessage : TooLongMessage;
            return false;
        }

        name = builder.ToString();
        return true;
    }

    /// <summary>
    /// What two names are compared on: letters and digits only, no accents, no case. So "Fulco E.M." is the persona
    /// "FulcoEM", and "José" is "Jose".
    /// </summary>
    /// <param name="value">A name or a persona handle.</param>
    /// <returns>The key; empty when the value holds no letter or digit.</returns>
    public static string Key(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return string.Empty;
        }

        string decomposed;
        try
        {
            decomposed = value.Normalize(NormalizationForm.FormKD);
        }
        catch (ArgumentException)
        {
            decomposed = value;
        }

        var builder = new StringBuilder(decomposed.Length);
        foreach (var rune in decomposed.EnumerateRunes())
        {
            if (Rune.IsLetterOrDigit(rune) && !IsInvisible(rune.Value))
            {
                builder.Append(Rune.ToLowerInvariant(rune).ToString());
            }
        }

        return builder.ToString();
    }

    /// <summary>The accepted punctuation, with the curly and long forms phones type mapped to the plain ones.</summary>
    private static char Punctuation(int value) => value switch
    {
        '.' or ',' or '(' or ')' => (char)value,
        '\'' or 0x2018 or 0x2019 or 0x02BC => '\'',
        '-' or 0x2010 or 0x2011 or 0x2012 or 0x2013 or 0x2014 => '-',
        _ => '\0',
    };

    /// <summary>Letters and marks that draw nothing: fillers, the grapheme joiner and variation selectors.</summary>
    private static bool IsInvisible(int value) =>
        value is 0x034F or 0x115F or 0x1160 or 0x17B4 or 0x17B5 or 0x3164 or 0xFFA0
            or (>= 0x180B and <= 0x180F) or (>= 0xFE00 and <= 0xFE0F) or (>= 0xE0100 and <= 0xE01EF);
}

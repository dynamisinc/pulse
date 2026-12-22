namespace Pulse.WebApi.Features.Social.PersonaAdmin;

using System.Diagnostics.CodeAnalysis;
using System.Text.RegularExpressions;

/// <summary>
/// The staff-authored persona handle rule (persona-management 03, decision 2): trim, strip ONE leading <c>@</c>, then
/// 1 to <see cref="MaxLength"/> of <c>A–Z a–z 0–9 _</c>. Shared by <c>POST /api/staff/personas</c> and the handle
/// field of the persona PATCH, so both refuse and normalize identically. Pure and static.
/// </summary>
/// <remarks>
/// The rule admits only ASCII letters, digits and underscore, so a normalized handle cannot carry markup, control,
/// bidirectional or lookalike characters (NFR-004) and needs no sanitizer pass. The stored form never has a leading
/// <c>@</c> (the seeder's convention, and what the per-exercise unique index compares). Uniqueness is NOT decided here:
/// it is a per-exercise, case-insensitive database question the services answer.
/// </remarks>
public static partial class PersonaHandleRule
{
    /// <summary>The longest stored handle (after the optional <c>@</c> is stripped).</summary>
    public const int MaxLength = 30;

    /// <summary>
    /// Normalizes and validates <paramref name="raw"/>.
    /// </summary>
    /// <param name="raw">The handle as the caller sent it (may carry surrounding whitespace and one leading <c>@</c>).</param>
    /// <param name="handle">The stored form (no <c>@</c>), when valid.</param>
    /// <param name="error">The 400 message, when invalid.</param>
    /// <returns><c>true</c> when the handle satisfies the rule.</returns>
    public static bool TryNormalize(
        string? raw,
        [NotNullWhen(true)] out string? handle,
        [NotNullWhen(false)] out string? error)
    {
        handle = null;
        error = null;

        // A raw value far beyond the bound is refused before any work (the regex is bounded anyway).
        if (raw is null || raw.Length > MaxLength * PersonaProfilePatchParser.RawLengthFactor)
        {
            error = PersonaAdminMessages.HandleFormat;
            return false;
        }

        var candidate = raw.Trim();
        if (candidate.StartsWith('@'))
        {
            candidate = candidate[1..];
        }

        if (!HandlePattern().IsMatch(candidate))
        {
            error = PersonaAdminMessages.HandleFormat;
            return false;
        }

        handle = candidate;
        return true;
    }

    /// <summary>1–30 ASCII letters, digits or underscores; <c>\z</c> so a trailing newline never matches.</summary>
    [GeneratedRegex(@"^[A-Za-z0-9_]{1,30}\z", RegexOptions.CultureInvariant)]
    private static partial Regex HandlePattern();
}

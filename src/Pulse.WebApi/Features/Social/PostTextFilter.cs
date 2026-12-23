namespace Pulse.WebApi.Features.Social;

using System.Text;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// The feed read's text filters (feeds-discovery/08, #345): posts carrying a hashtag, and posts matching a search. They
/// only ever narrow an already exercise-scoped query (COR-001), and user text reaches SQL as a parameter with its
/// wildcards escaped (NFR-004).
/// </summary>
/// <remarks>
/// <b>One definition of a hashtag.</b> The client's is <c>features/social/utils/hashtags.ts</c>: a <c>#</c> not preceded
/// by <c>[0-9A-Za-z_#&amp;]</c>, then a run of <c>[0-9A-Za-z_]</c> holding at least one letter, compared without case. The
/// <c>LIKE</c> pattern here says the same thing. It runs under a binary collation, because under the database's own
/// collation a range such as <c>[a-z]</c> also matches accented letters; case is folded by listing both forms.
/// </remarks>
public static class PostTextFilter
{
    /// <summary>The longest <c>tag</c> or <c>q</c> accepted.</summary>
    public const int MaxLength = 100;

    /// <summary>The most search terms accepted.</summary>
    public const int MaxTerms = 10;

    /// <summary>The 400 for a <c>tag</c> that is empty or too long.</summary>
    public const string TagInvalid = "tag must be 1 to 100 characters.";

    /// <summary>The 400 for a <c>q</c> that is too long or has too many words.</summary>
    public const string QueryInvalid = "q must be at most 100 characters and 10 words.";

    private const string BinaryCollation = "Latin1_General_100_BIN2";
    private const string Word = "0-9A-Za-z_";

    /// <summary>The posts whose body carries exactly <paramref name="tag"/> (no leading <c>#</c>), in any casing.</summary>
    /// <param name="posts">The scoped posts.</param>
    /// <param name="tag">The tag.</param>
    /// <returns>The narrowed query; empty for text that can never be a hashtag.</returns>
    public static IQueryable<Post> WithTag(this IQueryable<Post> posts, string tag)
    {
        ArgumentNullException.ThrowIfNull(tag);

        return IsWord(tag) && tag.Any(char.IsAsciiLetter)
            ? posts.WhereBodyLike($"%[^{Word}#&]#{FoldCase(tag)}[^{Word}]%")
            : posts.Where(_ => false);
    }

    /// <summary>
    /// The posts matching a search: every whitespace-separated term appears in the body or, when the query starts with
    /// <c>#</c>, the body carries a hashtag that starts with it. A superset of the client's own matcher
    /// (<c>explore/search.ts</c>), which runs over the result.
    /// </summary>
    /// <param name="posts">The scoped posts.</param>
    /// <param name="query">The raw query.</param>
    /// <returns>The narrowed query; empty when there is nothing searchable.</returns>
    public static IQueryable<Post> MatchingSearch(this IQueryable<Post> posts, string query)
    {
        ArgumentNullException.ThrowIfNull(query);

        var trimmed = query.Trim();
        if (trimmed.StartsWith('#'))
        {
            var prefix = Terms(trimmed[1..]).FirstOrDefault() ?? string.Empty;
            return IsWord(prefix)
                ? posts.WhereBodyLike($"%[^{Word}#&]#{FoldCase(prefix)}%")
                : posts.Where(_ => false);
        }

        var terms = Terms(trimmed.StartsWith('@') ? trimmed[1..] : trimmed);
        if (terms.Length == 0)
        {
            return posts.Where(_ => false);
        }

        // Contains is parameterized, and the column's own collation makes it case-insensitive.
        return terms.Aggregate(posts, (matching, term) => matching.Where(post => post.Body.Contains(term)));
    }

    /// <summary>Whether <paramref name="query"/> is within the length and word limits.</summary>
    /// <param name="query">The raw query.</param>
    /// <returns><c>true</c> when it may be searched.</returns>
    public static bool IsWithinLimits(string query)
    {
        ArgumentNullException.ThrowIfNull(query);
        return query.Length <= MaxLength && Terms(query).Length <= MaxTerms;
    }

    private static string[] Terms(string text) =>
        text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);

    private static bool IsWord(string text) =>
        text.Length > 0 && text.All(c => char.IsAsciiLetterOrDigit(c) || c == '_');

    /// <summary><c>Ab_1</c> as <c>[Aa][Bb][_]1</c>: both cases of a letter, and <c>_</c> as itself, not a wildcard.</summary>
    private static string FoldCase(string word)
    {
        var pattern = new StringBuilder(word.Length * 4);
        foreach (var c in word)
        {
            if (char.IsAsciiLetter(c))
            {
                pattern.Append('[').Append(char.ToUpperInvariant(c)).Append(char.ToLowerInvariant(c)).Append(']');
            }
            else if (c == '_')
            {
                pattern.Append("[_]");
            }
            else
            {
                pattern.Append(c);
            }
        }

        return pattern.ToString();
    }

    /// <summary>
    /// Matches the body with a space on each side, so "not preceded by" and "not followed by" also hold at its ends.
    /// </summary>
    private static IQueryable<Post> WhereBodyLike(this IQueryable<Post> posts, string pattern) =>
        posts.Where(post => EF.Functions.Like(EF.Functions.Collate(" " + post.Body + " ", BinaryCollation), pattern));
}

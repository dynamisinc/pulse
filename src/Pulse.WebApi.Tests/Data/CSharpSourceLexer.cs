namespace Pulse.WebApi.Tests.Data;

using System;
using System.Collections.Generic;
using System.Text;

/// <summary>
/// A small C# source lexer for the source sweeps: it separates CODE from string/char literals and comments, so a pattern
/// matched against <see cref="LexedSource.Code"/> can never be fooled by a <c>//</c> inside a string (<c>"http://x"</c>) or
/// by text inside a literal, and a marker counts only when it sits in a real <c>//</c> comment.
/// </summary>
/// <remarks>
/// Covered: line comments, block comments, regular <c>"..."</c> (escapes), verbatim <c>@"..."</c> (<c>""</c>), interpolated
/// <c>$"..."</c> and <c>$@"..."</c> / <c>@$"..."</c> (holes lexed as code, <c>{{</c> / <c>}}</c> as text), raw
/// <c>"""..."""</c> and interpolated raw <c>$$"""..."""</c> (any quote and dollar count), and char literals. Interpolation
/// holes stay CODE in <see cref="LexedSource.Code"/>, so a call inside a hole is still seen; everything else in a literal
/// or comment is blanked (newlines kept, so line numbers and offsets are preserved). Not covered (and not used in the tree):
/// preprocessor directives are treated as code.
/// </remarks>
internal static class CSharpSourceLexer
{
    /// <summary>Lexes <paramref name="text"/>.</summary>
    /// <param name="text">The whole source file.</param>
    /// <returns>The code mask, the literals and the line comments.</returns>
    public static LexedSource Lex(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        var state = new State(text);
        var i = 0;
        LexCode(state, ref i, stopAtUnmatchedClose: false);
        return new LexedSource(text, new string(state.Code), state.Literals, state.Comments);
    }

    private static void LexCode(State state, ref int i, bool stopAtUnmatchedClose)
    {
        var s = state.Text;
        var depth = 0;
        while (i < s.Length)
        {
            var c = s[i];
            if (c == '/' && Peek(s, i + 1) == '/')
            {
                var start = i;
                while (i < s.Length && s[i] != '\n')
                {
                    i++;
                }

                state.Comments.Add(new LineComment(start, s[start..i].TrimEnd('\r')));
                state.Mask(start, i);
                continue;
            }

            if (c == '/' && Peek(s, i + 1) == '*')
            {
                var start = i;
                var end = s.IndexOf("*/", i + 2, StringComparison.Ordinal);
                i = end < 0 ? s.Length : end + 2;
                state.Mask(start, i);
                continue;
            }

            if (stopAtUnmatchedClose)
            {
                if (c == '{')
                {
                    depth++;
                }
                else if (c == '}')
                {
                    if (depth == 0)
                    {
                        return;
                    }

                    depth--;
                }
            }

            if (TryLexString(state, ref i))
            {
                continue;
            }

            if (c == '\'')
            {
                var start = i++;
                while (i < s.Length && s[i] != '\'' && s[i] != '\n')
                {
                    i += s[i] == '\\' ? 2 : 1;
                }

                i = Math.Min(i + 1, s.Length);
                state.Mask(start, i);
                continue;
            }

            i++;
        }
    }

    private static bool TryLexString(State state, ref int i)
    {
        var s = state.Text;
        var j = i;
        var dollars = 0;
        var verbatim = false;
        while (j < s.Length)
        {
            if (s[j] == '$')
            {
                dollars++;
                j++;
            }
            else if (s[j] == '@' && !verbatim)
            {
                verbatim = true;
                j++;
            }
            else
            {
                break;
            }
        }

        if (j >= s.Length || s[j] != '"' || (i > 0 && j > i && IsIdentifierChar(s[i - 1])))
        {
            return false;
        }

        var quotes = 0;
        while (j + quotes < s.Length && s[j + quotes] == '"')
        {
            quotes++;
        }

        var start = i;
        var content = new StringBuilder();
        var holes = new List<(int Start, int End)>();
        int end;
        if (quotes >= 3 && !verbatim)
        {
            end = LexRaw(state, j + quotes, quotes, dollars, content, holes);
        }
        else if (quotes == 2)
        {
            end = j + 2; // the empty string
        }
        else
        {
            end = LexQuoted(state, j + 1, verbatim, dollars > 0, content, holes);
        }

        var last = start;
        foreach (var (holeStart, holeEnd) in holes)
        {
            state.Mask(last, holeStart);
            last = holeEnd;
        }

        state.Mask(last, end);
        state.Literals.Add(new StringLiteral(start, end, content.ToString(), holes.Count, dollars > 0));
        i = end;
        return true;
    }

    private static int LexQuoted(State state, int k, bool verbatim, bool interpolated, StringBuilder content, List<(int, int)> holes)
    {
        var s = state.Text;
        while (k < s.Length)
        {
            var c = s[k];
            if (verbatim && c == '"')
            {
                if (Peek(s, k + 1) == '"')
                {
                    content.Append('"');
                    k += 2;
                    continue;
                }

                return k + 1;
            }

            if (!verbatim)
            {
                if (c == '\\')
                {
                    content.Append(s, k, Math.Min(2, s.Length - k));
                    k += 2;
                    continue;
                }

                if (c == '"')
                {
                    return k + 1;
                }

                if (c == '\n')
                {
                    return k; // unterminated: stop at the line end
                }
            }

            if (interpolated && c == '{')
            {
                if (Peek(s, k + 1) == '{')
                {
                    content.Append('{');
                    k += 2;
                    continue;
                }

                k = LexHole(state, k + 1, 1, content, holes);
                continue;
            }

            if (interpolated && c == '}' && Peek(s, k + 1) == '}')
            {
                content.Append('}');
                k += 2;
                continue;
            }

            content.Append(c);
            k++;
        }

        return s.Length;
    }

    private static int LexRaw(State state, int k, int quotes, int dollars, StringBuilder content, List<(int, int)> holes)
    {
        var s = state.Text;
        while (k < s.Length)
        {
            if (s[k] == '"')
            {
                var run = 0;
                while (k + run < s.Length && s[k + run] == '"')
                {
                    run++;
                }

                if (run >= quotes)
                {
                    return k + run;
                }

                content.Append('"', run);
                k += run;
                continue;
            }

            if (dollars > 0 && s[k] == '{')
            {
                var run = 0;
                while (k + run < s.Length && s[k + run] == '{')
                {
                    run++;
                }

                if (run >= dollars)
                {
                    content.Append('{', run - dollars);
                    k = LexHole(state, k + run, dollars, content, holes);
                    continue;
                }

                content.Append('{', run);
                k += run;
                continue;
            }

            content.Append(s[k]);
            k++;
        }

        return s.Length;
    }

    /// <summary>Lexes one interpolation hole as CODE, up to its closing braces; returns the index after them.</summary>
    private static int LexHole(State state, int k, int closingBraces, StringBuilder content, List<(int, int)> holes)
    {
        var i = k;
        LexCode(state, ref i, stopAtUnmatchedClose: true);
        holes.Add((k, i));
        content.Append("@p");
        for (var n = 0; n < closingBraces && i < state.Text.Length && state.Text[i] == '}'; n++)
        {
            i++;
        }

        return i;
    }

    private static char Peek(string s, int index) => index < s.Length ? s[index] : '\0';

    private static bool IsIdentifierChar(char c) => char.IsLetterOrDigit(c) || c == '_';

    private sealed class State(string text)
    {
        public string Text { get; } = text;

        public char[] Code { get; } = text.ToCharArray();

        public List<StringLiteral> Literals { get; } = [];

        public List<LineComment> Comments { get; } = [];

        public void Mask(int from, int to)
        {
            for (var k = from; k < to && k < Code.Length; k++)
            {
                if (Code[k] is not ('\n' or '\r'))
                {
                    Code[k] = ' ';
                }
            }
        }
    }
}

/// <summary>A lexed file: the original text, the code mask (same length), the string literals and the line comments.</summary>
internal sealed class LexedSource
{
    private readonly int[] _lineStarts;

    public LexedSource(string text, string code, List<StringLiteral> literals, List<LineComment> comments)
    {
        Text = text;
        Code = code;
        Literals = literals;
        Comments = comments;
        var starts = new List<int> { 0 };
        for (var k = 0; k < text.Length; k++)
        {
            if (text[k] == '\n')
            {
                starts.Add(k + 1);
            }
        }

        _lineStarts = [.. starts];
        CodeLines = code.Split('\n');
    }

    /// <summary>The original text.</summary>
    public string Text { get; }

    /// <summary>The text with every literal (except interpolation holes) and comment blanked.</summary>
    public string Code { get; }

    /// <summary><see cref="Code"/> split into lines.</summary>
    public string[] CodeLines { get; }

    /// <summary>The string literals, in order.</summary>
    public List<StringLiteral> Literals { get; }

    /// <summary>The real <c>//</c> comments, in order.</summary>
    public List<LineComment> Comments { get; }

    /// <summary>The zero-based line of <paramref name="index"/>.</summary>
    public int LineOf(int index)
    {
        var found = Array.BinarySearch(_lineStarts, index);
        return found >= 0 ? found : ~found - 1;
    }
}

/// <summary>A string literal: its span, its text (holes as <c>@p</c>), its hole count and whether it is interpolated.</summary>
internal sealed record StringLiteral(int Start, int End, string Content, int Holes, bool Interpolated);

/// <summary>A real <c>//</c> comment: where it starts and its text (from the slashes to the line end).</summary>
internal sealed record LineComment(int Start, string Text);

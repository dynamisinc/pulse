/**
 * features/weather/staff/model/text.ts
 * ---------------------------------------------------------------------------
 * Plain-text helpers for the weather editors (weather-source story 11; story 01's plain-text
 * body policy, NFR-004). STAFF world, pure, no React.
 *
 * WHAT THE SERVER DOES (story 01 AC "Plain-text body policy"): every weather payload string and the
 * narrative go through the plain-text sanitizer: tags are stripped, control characters removed,
 * lengths capped by REJECTION (never by truncation). So the editors:
 *   - remove control / invisible characters as the controller types (`cleanLine`, `cleanBlock`), so
 *     what is held is what the server would keep;
 *   - never truncate: an over-long value is reported by the validators, the controller shortens it;
 *   - leave `<` and `>` alone (the server strips tags; the form says so in its helper text).
 * The HEADLINE is the exception to all of it: it is stored verbatim (trim only, D4-010), so it is
 * never cleaned here.
 */

// Control characters, line / paragraph separators, zero-width and bidi controls (the same set the
// news payload policy and the server's plain-text cleaner remove). The single-line variant removes
// newline and tab as well; the block variant keeps both (code points 9 and 10). Built from code
// point ranges so no invisible character ever sits in this source file.
const BASE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x7f, 0x9f], [0xad, 0xad], [0x61c, 0x61c], [0x2028, 0x2029], [0xfeff, 0xfeff],
  [0x200b, 0x200f], [0x2060, 0x2064], [0x202a, 0x202e], [0x2066, 0x2069],
]

const BACKSLASH = String.fromCharCode(92)
const escape = (code: number): string => `${BACKSLASH}u${code.toString(16).padStart(4, '0')}`

function invisible(ranges: ReadonlyArray<readonly [number, number]>): RegExp {
  const body = [...ranges, ...BASE_RANGES].map(([from, to]) => `${escape(from)}-${escape(to)}`).join('')
  return new RegExp(`[${body}]`, 'g')
}

const INVISIBLE_LINE = invisible([[0x0, 0x1f]])
const INVISIBLE_BLOCK = invisible([[0x0, 0x8], [0xb, 0x1f]])

/** A single-line value with every control and invisible character removed. */
export function cleanLine(value: string): string {
  return value.replace(INVISIBLE_LINE, '')
}

/** A multi-line value: CRLF folded to LF, controls and invisibles removed, line breaks kept. */
export function cleanBlock(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(INVISIBLE_BLOCK, '')
}

/**
 * Length in UTF-16 units: what the server's weather payload reader counts for every cleaned
 * string (`cleaned.Length`), so an emoji is 2 here. Only the post text is counted in code points.
 */
export function units(value: string): number {
  return value.length
}

/** The content funnel's headline cap, counted in UTF-16 units (`ContentPublishService.Fields`). */
export const HEADLINE_UNITS_MAX = 300

/** Length in code points: the unit the server uses for the post text only. */
export function codePoints(value: string): number {
  return Array.from(value).length
}

/** The helper line shown under every plain-text field. */
export const PLAIN_TEXT_HINT = 'Plain text only: tags are removed when saved.'

/**
 * An approximation of the server's tag stripping (`PostSanitizer`: a tag is `<`, an optional
 * `/`, an
 * ASCII letter, anything but `>`, then `>`; `<script>` and `<style>` go WITH their contents; it
 * strips until stable so a removal that rebuilds a tag is stripped too). It is used ONLY to
 * MEASURE (length and emptiness), never to rewrite what is stored: the server owns the real
 * cleaning, so this can differ on exotic input (a known difference, see the story's follow-ups).
 */
export function stripTags(value: string): string {
  let current = value
  for (let pass = 0; pass < 20 && current.includes('<'); pass += 1) {
    const next = current
      .replace(/<\s*(script|style)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
      .replace(/<\/?[A-Za-z][^>]*>/g, '')
    if (next === current) break
    current = next
  }
  return current
}

/** What the server measures: tags stripped, then trimmed (the headline is verbatim). */
export function measured(value: string): string {
  return stripTags(value).trim()
}

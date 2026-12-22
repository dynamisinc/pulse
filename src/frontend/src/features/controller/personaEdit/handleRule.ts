/**
 * features/controller/personaEdit/handleRule.ts
 * ---------------------------------------------------------------------------
 * The persona HANDLE RULE, as the console mirrors it (persona-management story 03 /
 * persona-operation story 05, #55; build decision 2). Pure, staff world, no React.
 *
 * The server is the authority (and also checks uniqueness, case-insensitively, per exercise).
 * This is the client-side mirror so a typo reads as an inline error before the round trip:
 *
 *   - ONE leading `@` is stripped (the dialog shows an `@` prefix, but a pasted "@Kestrel" works);
 *   - then 1 to 30 characters of `A-Z a-z 0-9 _` — no spaces, no punctuation, no accents.
 *
 * Case is preserved as typed ("KestrelWater" stays that way); only uniqueness ignores case.
 */

/** The longest handle, after the `@` is stripped. */
export const HANDLE_MAX = 30

const HANDLE_PATTERN = /^[A-Za-z0-9_]+$/

/**
 * .NET's `string.Trim()` whitespace (`Char.IsWhiteSpace`): JS `\s` minus U+FEFF (the BOM is NOT
 * whitespace to .NET, so a BOM-prefixed handle must fail here exactly as it does on the server)
 * plus U+0085 (NEL, whitespace to .NET only).
 */
const DOTNET_WHITESPACE = '(?:[^\\S\\uFEFF]|\\u0085)'
const TRIM_PATTERN = new RegExp(`^${DOTNET_WHITESPACE}+|${DOTNET_WHITESPACE}+$`, 'g')

/** Trims (as .NET does), then strips ONE leading `@`. The result is what goes on the wire. */
export function normalizeHandle(raw: string): string {
  // (replace, not slice: the worlds test bans cutting user text anywhere in this folder.)
  return raw.replace(TRIM_PATTERN, '').replace(/^@/, '')
}

/** The inline problem with a typed handle, or `undefined` when it is acceptable. */
export function handleProblem(raw: string): string | undefined {
  const handle = normalizeHandle(raw)
  if (handle.length === 0) return 'Handle is required.'
  if (!HANDLE_PATTERN.test(handle)) {
    return 'Handle can only use letters A-Z, numbers 0-9 and underscores (_), with no spaces.'
  }
  if (handle.length > HANDLE_MAX) {
    return `Handle must be at most ${HANDLE_MAX} characters (${handle.length - HANDLE_MAX} over).`
  }
  return undefined
}

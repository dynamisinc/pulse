/**
 * features/news/breaking/breakingModel.ts
 * ---------------------------------------------------------------------------
 * The one reader of `payload.breaking` (news-network 07; NWS-012, D3-P4). Pure, no React.
 *
 * The wire shape (story 01's participant projection) is `payload.breaking = { text } | null`.
 * Anything else (absent, null, a boolean, a string, an object without text, blank text) is NOT
 * breaking: the slot stays empty. There is no fake `true` path and the platform never invents a
 * string. The text is returned exactly as the controller wrote it (verbatim; never trimmed,
 * uppercased or rewritten); only a blank value is treated as unset.
 */

import type { JsonObject } from '@/features/channels'

/** The controller's breaking text, verbatim, or `null` when the slot must stay empty. */
export function breakingTextOf(payload: JsonObject | null | undefined): string | null {
  const breaking = payload?.breaking
  if (typeof breaking !== 'object' || breaking === null || Array.isArray(breaking)) return null
  const text: unknown = (breaking as Record<string, unknown>).text
  return typeof text === 'string' && text.trim() !== '' ? text : null
}

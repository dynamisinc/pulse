/**
 * features/participantPasswordReset/resetToken.ts
 * ---------------------------------------------------------------------------
 * Where the participant reset page gets its one-time token, and how it is kept out of sight.
 *
 *   1. The URL FRAGMENT (`/reset#token=...`): never sent to a server or in a Referer, which is
 *      why a copied link uses it. `stripResetFragment` removes it from the address bar.
 *   2. Router NAVIGATION STATE (`{ resetToken }`): the temporary-password sign-in hands the
 *      token over this way so it is never in any URL. `clearNavigationState` empties the history
 *      entry's state once it has been read.
 *
 * Never a query string; never logged; only ever sent in the POST body. World: PARTICIPANT. No UI.
 */

/** The router state the sign-in page passes to the reset page (temporary-password flow). */
export interface ResetNavigationState {
  readonly resetToken: string
}

/** Narrows unknown router state to `ResetNavigationState` (non-empty string token). */
export function readStateToken(state: unknown): string | null {
  if (typeof state !== 'object' || state === null) return null
  const token = (state as Record<string, unknown>).resetToken
  return typeof token === 'string' && token.trim().length > 0 ? token.trim() : null
}

/** Returns the token in `#token=...`, or null when absent/empty. Pure read. */
export function readFragmentToken(hash: string = window.location.hash): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, '')).get('token')
  return token !== null && token.trim().length > 0 ? token.trim() : null
}

/** Removes the fragment from the address bar without navigating. Idempotent. */
export function stripResetFragment(): void {
  if (window.location.hash === '') return
  window.history.replaceState(
    window.history.state,
    '',
    window.location.pathname + window.location.search,
  )
}

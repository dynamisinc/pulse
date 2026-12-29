/**
 * core/auth/groupLinkGuest.ts
 * ---------------------------------------------------------------------------
 * Remembers that this browser's participant joined with the GROUP LINK (easy-login 15).
 *
 * Such a guest has no personal link and no sign-in name on a card: this browser is their
 * only way in. So two ordinary controls would strand them, and both ask this module first:
 *  - "Sign out" asks before it signs out;
 *  - the "add to home screen" prompt is not shown (an installed app starts signed out).
 *
 * Set by the guest join, cleared by every other sign-in and by signing out. It holds only a
 * flag: never a name, token or id.
 */

const KEY = 'pulse:group-link-guest'

const SIGN_OUT_QUESTION =
  'Sign out? You joined with a group link, so you cannot sign back in as the same person '
  + 'without help from staff.'

export function markGroupLinkGuest(isGuest: boolean): void {
  try {
    if (isGuest) window.localStorage.setItem(KEY, '1')
    else window.localStorage.removeItem(KEY)
  } catch {
    // Storage blocked: the guest only loses the warning.
  }
}

export function isGroupLinkGuest(): boolean {
  try {
    return window.localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

/** `true` when sign-out may go ahead. Asks only a group-link guest. */
export function confirmParticipantSignOut(): boolean {
  if (!isGroupLinkGuest()) return true
  if (!window.confirm(SIGN_OUT_QUESTION)) return false
  markGroupLinkGuest(false)
  return true
}

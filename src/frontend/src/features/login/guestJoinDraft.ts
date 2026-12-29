/**
 * features/login/guestJoinDraft.ts
 * ---------------------------------------------------------------------------
 * What the group-link page keeps until the guest is in (feature: easy-login, story 15).
 * The page takes the token out of the address bar, so a refresh would otherwise leave the
 * guest with nothing. `sessionStorage`: this tab only, gone when it closes, and removed as
 * soon as the join succeeds or the link turns out to be no good. The group link is meant to
 * be shared, so this is a smaller secret than a personal link (which is never stored).
 *
 * Every call is best effort: with storage blocked the page still works, and only a refresh
 * loses the link. World: participant (pre-auth). No UI.
 */

const STORAGE_KEY = 'pulse.guestJoin'

export interface GuestJoinDraft {
  readonly token: string
  /** Sent with every attempt, so a repeat returns the same account. */
  readonly joinKey: string
  readonly name: string
}

export function readGuestJoinDraft(): GuestJoinDraft | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as
      Partial<GuestJoinDraft> | null
    if (typeof value?.token !== 'string' || typeof value.joinKey !== 'string') return null
    return {
      token: value.token,
      joinKey: value.joinKey,
      name: typeof value.name === 'string' ? value.name : '',
    }
  } catch {
    return null
  }
}

export function saveGuestJoinDraft(draft: GuestJoinDraft): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(draft))
  } catch {
    // Storage is blocked or full: see the header.
  }
}

export function clearGuestJoinDraft(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    // Nothing was stored.
  }
}

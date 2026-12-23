/**
 * features/social/services/homeDraftStore.ts
 * ---------------------------------------------------------------------------
 * The Home composer's unsent TEXT, so leaving Social (for `/alerts`, another
 * channel) does not lose it; its IN-FLIGHT publish, so the composer that
 * remounts stays locked and cannot send the same draft twice; and how its last
 * publish FAILED, so that composer shows the same banner, until an edit or the next
 * publish. It also counts the drafts used up by a post: a composer compares the
 * count with the one it rendered with, so a post landing before it could subscribe
 * is not missed. In memory only: it
 * dies with the tab, and every sign-out and sign-in clears it
 * (`registerSessionReset`). Keyed by the whole identity (exercise, persona,
 * account, acting human), so no other identity or exercise ever reads it
 * (XC-001), a shared org persona included.
 *
 * World: participant. No UI.
 */

import { registerSessionReset } from '@/core/auth/sessionReset'

/** Whose draft it is. */
export interface HomeDraftOwner {
  readonly exerciseId: string
  readonly personaId: string
  readonly accountId: string
  readonly actingHumanId: string
}

/** How the last publish failed (structurally the composer's `PublishFailure`). */
export interface HomeDraftOutcome {
  readonly kind: 'failed' | 'refused' | 'unconfirmed'
  readonly message: string
  /** The post carried attachments, which only the composer that sent it still holds. */
  readonly hadMedia?: boolean
}

const drafts = new Map<string, string>()
const inFlight = new Map<string, Set<symbol>>()
const outcomes = new Map<string, HomeDraftOutcome>()
// Outlives the outcome: an edit clears the banner, only the next publish clears this.
const lostAttachments = new Map<string, HomeDraftOutcome['kind']>()
// Never reset: a bare count, and going back would look like another post.
const postedCounts = new Map<string, number>()
const listeners = new Map<string, Set<() => void>>()

const keyOf = (owner: HomeDraftOwner) => JSON.stringify(
  [owner.exerciseId, owner.personaId, owner.accountId, owner.actingHumanId],
)

function notify(key: string): void {
  for (const listener of listeners.get(key) ?? []) listener()
}

export const homeDraftStore = {
  get(owner: HomeDraftOwner): string | undefined {
    return drafts.get(keyOf(owner))
  },

  set(owner: HomeDraftOwner, text: string): void {
    if (text === '') drafts.delete(keyOf(owner))
    else drafts.set(keyOf(owner), text)
  },

  /** `text` was posted: drop the draft unless it has been edited since, and count it. */
  clearPosted(owner: HomeDraftOwner, text: string): void {
    const key = keyOf(owner)
    if (drafts.get(key) !== text) return
    drafts.delete(key)
    postedCounts.set(key, (postedCounts.get(key) ?? 0) + 1)
    notify(key)
  },

  /** How many of this owner's drafts a post has used up. */
  postedCount(owner: HomeDraftOwner): number {
    return postedCounts.get(keyOf(owner)) ?? 0
  },

  /**
   * Records a publish in flight, dropping any earlier outcome. Call the returned
   * function once it settles, with the outcome if it failed.
   */
  beginPublish(owner: HomeDraftOwner): (outcome?: HomeDraftOutcome) => void {
    const key = keyOf(owner)
    outcomes.delete(key)
    lostAttachments.delete(key)
    const token = Symbol('publish')
    const set = inFlight.get(key) ?? new Set<symbol>()
    set.add(token)
    inFlight.set(key, set)
    notify(key)
    return outcome => {
      // A publish from before a session reset finds nothing of its own to settle.
      if (!inFlight.get(key)?.delete(token)) return
      if (outcome !== undefined) outcomes.set(key, outcome)
      if (outcome?.hadMedia === true) lostAttachments.set(key, outcome.kind)
      notify(key)
    }
  },

  isPublishing(owner: HomeDraftOwner): boolean {
    return (inFlight.get(keyOf(owner))?.size ?? 0) > 0
  },

  /** How this owner's last publish failed, if it did. */
  getOutcome(owner: HomeDraftOwner): HomeDraftOutcome | undefined {
    return outcomes.get(keyOf(owner))
  },

  clearOutcome(owner: HomeDraftOwner): void {
    const key = keyOf(owner)
    if (outcomes.delete(key)) notify(key)
  },

  /**
   * How this owner's last publish failed, if it failed with attachments. A composer
   * that did not send it no longer has them.
   */
  getLostAttachments(owner: HomeDraftOwner): HomeDraftOutcome['kind'] | undefined {
    return lostAttachments.get(keyOf(owner))
  },

  /** Calls `listener` when anything above may have changed for this owner. */
  subscribe(owner: HomeDraftOwner, listener: () => void): () => void {
    const key = keyOf(owner)
    const set = listeners.get(key) ?? new Set<() => void>()
    set.add(listener)
    listeners.set(key, set)
    return () => {
      set.delete(listener)
    }
  },

  reset(): void {
    drafts.clear()
    const keys = new Set([...inFlight.keys(), ...outcomes.keys(), ...lostAttachments.keys()])
    inFlight.clear()
    outcomes.clear()
    lostAttachments.clear()
    for (const key of keys) notify(key)
  },
}

registerSessionReset(() => homeDraftStore.reset(), import.meta.hot)

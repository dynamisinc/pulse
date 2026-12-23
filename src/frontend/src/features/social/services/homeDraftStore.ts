/**
 * features/social/services/homeDraftStore.ts
 * ---------------------------------------------------------------------------
 * The Home composer's unsent TEXT, so leaving Social (for `/alerts`, another
 * channel) does not lose it; its IN-FLIGHT publish, so the composer that
 * remounts stays locked and cannot send the same draft twice; and the warning of a
 * publish that ended UNCONFIRMED (the post may exist), so that composer shows it
 * too, until an edit or the next publish. In memory only: it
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

type Listeners = Map<string, Set<() => void>>

const drafts = new Map<string, string>()
const inFlight = new Map<string, Set<symbol>>()
const unconfirmed = new Map<string, string>()
const postedListeners: Listeners = new Map()
const publishingListeners: Listeners = new Map()

const keyOf = (owner: HomeDraftOwner) => JSON.stringify(
  [owner.exerciseId, owner.personaId, owner.accountId, owner.actingHumanId],
)

function listen(listeners: Listeners, key: string, listener: () => void): () => void {
  const set = listeners.get(key) ?? new Set<() => void>()
  set.add(listener)
  listeners.set(key, set)
  return () => {
    set.delete(listener)
  }
}

function notify(listeners: Listeners, key: string): void {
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

  /** `text` was posted: drop the draft unless it has been edited since, and tell its composer. */
  clearPosted(owner: HomeDraftOwner, text: string): void {
    const key = keyOf(owner)
    if (drafts.get(key) !== text) return
    drafts.delete(key)
    notify(postedListeners, key)
  },

  /** Calls `listener` when this owner's draft is used up by a post. Returns the unsubscribe. */
  onPosted(owner: HomeDraftOwner, listener: () => void): () => void {
    return listen(postedListeners, keyOf(owner), listener)
  },

  /**
   * Records a publish in flight, dropping any earlier warning. Call the returned
   * function once it settles, with the warning if it ended unconfirmed.
   */
  beginPublish(owner: HomeDraftOwner): (warning?: string) => void {
    const key = keyOf(owner)
    unconfirmed.delete(key)
    const token = Symbol('publish')
    const set = inFlight.get(key) ?? new Set<symbol>()
    set.add(token)
    inFlight.set(key, set)
    notify(publishingListeners, key)
    return warning => {
      // A publish from before a session reset finds nothing of its own to settle.
      if (!inFlight.get(key)?.delete(token)) return
      if (warning !== undefined) unconfirmed.set(key, warning)
      notify(publishingListeners, key)
    }
  },

  isPublishing(owner: HomeDraftOwner): boolean {
    return (inFlight.get(keyOf(owner))?.size ?? 0) > 0
  },

  /** The warning of this owner's last publish, if it ended unconfirmed. */
  getUnconfirmed(owner: HomeDraftOwner): string | undefined {
    return unconfirmed.get(keyOf(owner))
  },

  clearUnconfirmed(owner: HomeDraftOwner): void {
    const key = keyOf(owner)
    if (unconfirmed.delete(key)) notify(publishingListeners, key)
  },

  /** Calls `listener` when this owner's in-flight state or warning may have changed. */
  onPublishingChange(owner: HomeDraftOwner, listener: () => void): () => void {
    return listen(publishingListeners, keyOf(owner), listener)
  },

  reset(): void {
    drafts.clear()
    const keys = new Set([...inFlight.keys(), ...unconfirmed.keys()])
    inFlight.clear()
    unconfirmed.clear()
    for (const key of keys) notify(publishingListeners, key)
  },
}

registerSessionReset(() => homeDraftStore.reset(), import.meta.hot)

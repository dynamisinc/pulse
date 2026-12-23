/**
 * features/social/services/homeDraftStore.ts
 * ---------------------------------------------------------------------------
 * The Home composer's unsent TEXT, so leaving Social (for `/alerts`, another
 * channel) does not lose it. In memory only: it dies with the tab, and every
 * sign-out / sign-in clears it (`registerSessionReset`). Keyed by exercise AND
 * persona, so no other identity or exercise ever reads it (XC-001).
 *
 * World: participant. No UI.
 */

import { registerSessionReset } from '@/core/auth/sessionReset'

const drafts = new Map<string, string>()
const listeners = new Map<string, Set<() => void>>()

const keyOf = (exerciseId: string, personaId: string) => JSON.stringify([exerciseId, personaId])

export const homeDraftStore = {
  get(exerciseId: string, personaId: string): string | undefined {
    return drafts.get(keyOf(exerciseId, personaId))
  },

  set(exerciseId: string, personaId: string, text: string): void {
    if (text === '') drafts.delete(keyOf(exerciseId, personaId))
    else drafts.set(keyOf(exerciseId, personaId), text)
  },

  /** `text` was posted: drop the draft unless it has been edited since, and tell its composer. */
  clearPosted(exerciseId: string, personaId: string, text: string): void {
    const key = keyOf(exerciseId, personaId)
    if (drafts.get(key) !== text) return
    drafts.delete(key)
    for (const listener of listeners.get(key) ?? []) listener()
  },

  /** Calls `listener` when this owner's draft is used up by a post. Returns the unsubscribe. */
  onPosted(exerciseId: string, personaId: string, listener: () => void): () => void {
    const key = keyOf(exerciseId, personaId)
    const set = listeners.get(key) ?? new Set<() => void>()
    set.add(listener)
    listeners.set(key, set)
    return () => {
      set.delete(listener)
    }
  },

  reset(): void {
    drafts.clear()
  },
}

registerSessionReset(() => homeDraftStore.reset(), import.meta.hot)

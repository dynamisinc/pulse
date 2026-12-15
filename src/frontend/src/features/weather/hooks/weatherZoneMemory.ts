/**
 * features/weather/hooks/weatherZoneMemory.ts
 * ---------------------------------------------------------------------------
 * The reader's chosen zone, remembered for the session (weather-source story 08, WX-004: "the
 * selection persists for the session", client-side only, 03 Out of Scope). In memory, keyed by
 * exercise id, so a zone never carries across an exercise switch; cleared by the session reset
 * (sign-out / identity change). Nothing is written to storage and nothing goes to the server.
 * A remembered slug is only a REQUEST: the server's zone list decides whether it still exists.
 *
 * World: participant. No UI.
 */

import { registerSessionReset } from '@/core/auth/sessionReset'

const remembered = new Map<string, string>()

export function rememberedZone(exerciseId: string): string | undefined {
  return remembered.get(exerciseId)
}

export function rememberZone(exerciseId: string, zoneSlug: string): void {
  remembered.set(exerciseId, zoneSlug)
}

export function forgetZone(exerciseId: string): void {
  remembered.delete(exerciseId)
}

/** Forgets every remembered zone (a session reset; also for tests). */
export function resetZoneMemory(): void {
  remembered.clear()
}

registerSessionReset(resetZoneMemory, import.meta.hot ?? undefined)

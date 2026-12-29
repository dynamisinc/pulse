/**
 * features/social/services/heldPosts.ts
 * ---------------------------------------------------------------------------
 * Which posts this tab is holding right now, so `removalCatchUp` can ask the server whether any of
 * them was taken down while nothing was being pushed (CTL-025, #462). Participant world: a leaf
 * module, no UI, no network.
 *
 * Every participant surface that keeps posts registers a function returning them. It is called
 * only when a check runs, so registering costs nothing on render or on an arrival (NFR-002).
 *
 * Ids and scenario times only (XC-002, COR-053), and no exercise id: what is held came from the
 * session's own reads (COR-001).
 *
 * A NEW SURFACE that shows posts must register here (`hooks/useHeldPosts`) and filter by
 * `removedPosts`, or a post taken down during an outage stays on it.
 */

export interface HeldPost {
  readonly id: string
  /** The post's scenario instant (ISO), as the server sent it. */
  readonly scenarioTime: string
}

export type HeldPostSource = () => Iterable<HeldPost>

const sources = new Set<HeldPostSource>()
const listeners = new Set<() => void>()

/** Adds a source; returns its idempotent removal. */
function register(source: HeldPostSource): () => void {
  sources.add(source)
  for (const listener of [...listeners]) listener()
  return () => {
    sources.delete(source)
  }
}

/** Every post held now, once per id. */
function getAll(): readonly HeldPost[] {
  const byId = new Map<string, HeldPost>()
  for (const source of sources) {
    for (const { id, scenarioTime } of source()) byId.set(id, { id, scenarioTime })
  }
  return [...byId.values()]
}

/** Fires when a source is added. Returns an unsubscribe. */
function onRegister(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const heldPosts = { register, getAll, onRegister }

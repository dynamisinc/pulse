/**
 * features/portal/modules/socialStream/coalescer.ts
 * ---------------------------------------------------------------------------
 * The burst coalescer behind the portal's Pulse modules (exercise-portal story 10,
 * #774; NFR-002, SOC-071, WCAG 2.2.2). A small external store between a live source
 * (which may change four times a second) and what the participant sees:
 *
 *  - at most ONE visual update per `intervalMs` (4 s), always the newest `size` items;
 *  - no update while paused, or while the pointer or focus is in the list (`setHeld`),
 *    so nothing moves under someone reading or about to activate it;
 *  - the one exception: an item the source says is GONE (taken down) is blanked in
 *    place at once. Its slot stays, so nothing else moves. If that leaves nothing on
 *    screen, what remains is shown straight away (unless paused), so the module does
 *    not vanish for the rest of the window;
 *  - pause freezes what is shown; a list with nothing yet still takes its first content;
 *  - an arrival count for the polite announcement, raised at most every
 *    `announceMs` (30 s) and only as part of a visual update (one commit per update).
 *
 * It reads no clock: the windows are plain timers (COR-053: nothing here is shown as
 * a time). Participant world: pure TypeScript, no UI.
 */

export const UPDATE_INTERVAL_MS = 4_000
export const ANNOUNCE_INTERVAL_MS = 30_000

export type HoldSource = 'pointer' | 'focus'

export interface CoalescerSnapshot<T> {
  /** What is on screen: newest first, at most `size`. `null` = removed, slot kept. */
  readonly slots: readonly (T | null)[]
  readonly paused: boolean
  /** Running count of announced arrivals. */
  readonly arrivals: number
  /** The source has answered at least once. */
  readonly settled: boolean
  readonly failed: boolean
}

export interface CoalescerSource<T> {
  /** Newest first. */
  readonly items: readonly T[]
  readonly settled: boolean
  readonly failed: boolean
  /** True for a shown item the source has removed (not merely pushed down). */
  readonly isGone?: (item: T) => boolean
}

export interface Coalescer<T> {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => CoalescerSnapshot<T>
  readonly push: (source: CoalescerSource<T>) => void
  readonly setPaused: (paused: boolean) => void
  readonly setHeld: (source: HoldSource, held: boolean) => void
  /** Clears the timers. The store stays usable (StrictMode re-runs effects). */
  readonly dispose: () => void
  /** How many item ids are remembered for arrival counting (bounded; for tests). */
  readonly trackedCount: () => number
}

export interface CoalescerOptions<T> {
  readonly size: number
  readonly key: (item: T) => string
  /** Orders items in time; given, unseen items at or after the newest seen are arrivals. */
  readonly time?: (item: T) => number
  readonly intervalMs?: number
  readonly announceMs?: number
}

export function createCoalescer<T>(options: CoalescerOptions<T>): Coalescer<T> {
  const { size, key, time } = options
  const intervalMs = options.intervalMs ?? UPDATE_INTERVAL_MS
  const announceMs = options.announceMs ?? ANNOUNCE_INTERVAL_MS

  let snapshot: CoalescerSnapshot<T> = {
    slots: [], paused: false, arrivals: 0, settled: false, failed: false,
  }
  let latest: readonly T[] = []
  const listeners = new Set<() => void>()
  const held = new Set<HoldSource>()
  let cooldown: ReturnType<typeof setTimeout> | undefined
  let announceWait: ReturnType<typeof setTimeout> | undefined
  /** Id to time, only for items still inside the source window. */
  const seen = new Map<string, number>()
  let newest = Number.NEGATIVE_INFINITY
  let baselined = false
  let unannounced = 0

  const publish = (patch: Partial<CoalescerSnapshot<T>>) => {
    snapshot = { ...snapshot, ...patch }
    for (const listener of [...listeners]) listener()
  }

  const takeArrivals = (): number => {
    if (unannounced === 0 || announceWait !== undefined) return snapshot.arrivals
    const total = snapshot.arrivals + unannounced
    unannounced = 0
    announceWait = setTimeout(() => {
      announceWait = undefined
    }, announceMs)
    return total
  }

  const changed = (next: readonly T[]): boolean =>
    next.length !== snapshot.slots.length ||
    next.some((item, index) => {
      const shown = snapshot.slots[index]
      return shown === null || shown === undefined || key(shown) !== key(item)
    })

  const startWindow = () => {
    clearTimeout(cooldown)
    cooldown = setTimeout(() => {
      cooldown = undefined
      apply()
    }, intervalMs)
  }

  const apply = () => {
    if (held.size > 0 || cooldown !== undefined) return
    if (snapshot.paused && snapshot.slots.length > 0) return
    const next = latest.slice(0, size)
    if (!changed(next)) return
    startWindow()
    publish({ slots: next, arrivals: takeArrivals() })
  }

  const countArrivals = (items: readonly T[]) => {
    if (!time) return
    const floor = newest
    for (const item of items) {
      const id = key(item)
      if (seen.has(id)) continue
      const at = time(item)
      seen.set(id, at)
      // An older post sliding back into the window (after a removal) is not an arrival.
      if (baselined && !snapshot.paused && at >= floor) unannounced += 1
      if (at > newest) newest = at
    }
    baselined = true
    // Forget what has left the window: anything that old can never count as an arrival again.
    const oldest = Math.min(...items.map(time))
    for (const [id, at] of seen) {
      if (at < oldest) seen.delete(id)
    }
  }

  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => snapshot,
    trackedCount: () => seen.size,
    push: ({ items, settled, failed, isGone }) => {
      if (settled !== snapshot.settled || failed !== snapshot.failed) publish({ settled, failed })
      if (!settled) return
      latest = items
      countArrivals(items)
      if (isGone && snapshot.slots.some(item => item !== null && isGone(item))) {
        const slots = snapshot.slots.map(item => (item !== null && isGone(item) ? null : item))
        const emptied = slots.every(item => item === null)
        const refill = latest.filter(item => !isGone(item)).slice(0, size)
        // Nothing left on screen: there is nothing to move, so refill now.
        if (emptied && !snapshot.paused && refill.length > 0) {
          startWindow()
          publish({ slots: refill })
        } else {
          publish({ slots })
        }
      }
      apply()
    },
    setPaused: paused => {
      if (paused === snapshot.paused) return
      if (paused) unannounced = 0
      publish({ paused })
      apply()
    },
    setHeld: (source, on) => {
      if (on) held.add(source)
      else if (held.delete(source)) apply()
    },
    dispose: () => {
      clearTimeout(cooldown)
      clearTimeout(announceWait)
      cooldown = undefined
      announceWait = undefined
    },
  }
}

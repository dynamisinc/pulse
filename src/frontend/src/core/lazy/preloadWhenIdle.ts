/**
 * core/lazy/preloadWhenIdle.ts
 * ---------------------------------------------------------------------------
 * Fetches code the user is likely to need next, one file at a time while the browser is idle.
 *
 * World: platform. No UI.
 */

/** Leaves the current page's own requests alone before fetching anything ahead. */
export const PRELOAD_DELAY_MS = 2000

function whenIdle(run: () => void): void {
  // Safari has no requestIdleCallback.
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(run, { timeout: 5000 })
  } else {
    window.setTimeout(run, 200)
  }
}

/** Returns a function that stops any preload that has not started. Skipped in data saver mode. */
export function preloadWhenIdle(preloads: readonly (() => Promise<void>)[]): () => void {
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } }
  if (connection?.saveData === true || preloads.length === 0) return () => {}

  let stopped = false
  const queue = [...preloads]
  const next = () => {
    const preload = queue.shift()
    if (preload === undefined || stopped) return
    whenIdle(() => {
      if (!stopped) void preload().then(next)
    })
  }
  const timer = window.setTimeout(next, PRELOAD_DELAY_MS)
  return () => {
    stopped = true
    window.clearTimeout(timer)
  }
}

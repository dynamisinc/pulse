/**
 * core/lazy/chunkRecovery.ts
 * ---------------------------------------------------------------------------
 * Recovery for code files that fail to load.
 *
 * Built files have hashed names, and a deploy removes the old ones. A tab that was open
 * before the deploy can therefore ask for a file that is gone. Reloading fetches the new
 * index.html, which names the new files.
 *
 * Only a surface the user has just opened may reload the page. A background preload must not.
 *
 * World: platform. No UI, and nothing here is specific to an exercise (XC-001).
 */

const RELOADED_AT_KEY = 'pulse.chunkReloadedAt'

/** After an automatic reload, how long before another one is allowed. */
export const CHUNK_RELOAD_COOLDOWN_MS = 10 * 60 * 1000

const reloadPage = () => window.location.reload()

/**
 * Records an automatic reload. Returns false if there was one recently, or if it can't be
 * recorded: without a record, a file that is really missing would reload the page forever.
 */
function claimReload(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOADED_AT_KEY) ?? 0)
    if (Date.now() - last < CHUNK_RELOAD_COOLDOWN_MS) return false
    sessionStorage.setItem(RELOADED_AT_KEY, String(Date.now()))
    return true
  } catch {
    return false
  }
}

/**
 * Loads a code file. If that fails while online, reloads the page once. Offline, or when a
 * reload has not helped, the error is thrown for the caller to show.
 *
 * `isWanted` answers whether the user is still waiting for this file. If they have moved on, a
 * reload would interrupt what they are doing now.
 */
export async function loadWithRecovery<T>(
  load: () => Promise<T>,
  isWanted: () => boolean = () => true,
  reload: () => void = reloadPage,
): Promise<T> {
  try {
    return await load()
  } catch (error) {
    if (!isWanted() || !navigator.onLine || !claimReload()) throw error
    reload()
    // Keep the loading state on screen until the reload replaces the page.
    return new Promise<T>(() => {})
  }
}

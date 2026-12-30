/**
 * features/social/services/removedPosts.ts
 * ---------------------------------------------------------------------------
 * The session's set of TAKEN-DOWN post ids (demo-polish C5, story 22 "Takedown UI
 * and live feed removal"; CTL-025, XC-002, COR-001). A pure module-singleton data
 * store — no UI, no COBRA, no wall-clock — shared by both worlds as plain data.
 *
 * WHY IT EXISTS. A controller's takedown reaches an open participant feed as a
 * SignalR `PostRemoved { postId }` push (`realtimeFeed`), or — in mock mode, where
 * there is no hub — as a direct call from the console's `takedownService`. Either
 * way the effect is the same: "this id must stop being shown". Every surface that
 * could still be holding the post (the Home feed and its "new posts" buffer, the
 * Explore baseline that trending and search read) needs the SAME answer without
 * each of them wiring its own transport. This store is that one answer:
 *
 *   - `realtimeFeed` records an id here when a valid `PostRemoved` arrives
 *     (the singleton is wired at the bottom of that module);
 *   - `removalCatchUp` records the ids of held posts taken down while the push stream was cut,
 *     since a `PostRemoved` is never replayed;
 *   - the console's `takedownService` records the id on a successful takedown, so the
 *     console row can show "Removed" and a participant feed mounted in the same tab
 *     (mock mode, a staff preview) drops the post too;
 *   - `<Feed>` hides any displayed post whose id is here, drops it from the pill buffer
 *     and refuses to buffer it; the Explore store drops it from its baseline.
 *
 * WHAT IT HOLDS: opaque ids and nothing else — never the post's text, author or any
 * other content (XC-002). Consumers drop the whole post (the card leaves the DOM, the Explore
 * baseline forgets it) rather than mark it. This store does not reach into every in-memory cache:
 * the Home feed's frozen baseline and `ownPostStore` can still hold the removed post's view until
 * the next read or sign-out - nothing renders it.
 *
 * ISOLATION (COR-001). There is no `exerciseId` here and none is needed for
 * correctness: ids are server-issued GUIDs, unique across exercises, so an id only ever
 * suppresses exactly that one post. The set also dies with the SESSION —
 * `core/auth/endSession` calls {@link removedPosts.reset}, exactly as it does for
 * `ownPostStore` — so the next sign-in on the same tab never inherits it. This module
 * therefore stays a LEAF (no imports at all): `core/auth` imports it.
 *
 * SHAPE. `getAll()` returns a REFERENTIALLY-STABLE read-only snapshot (the identity only
 * changes on an `add` that adds something, or a `reset`), so `useSyncExternalStore` can
 * read it without looping and a consumer can memoize on it. An id that was never displayed is
 * recorded all the same (a baseline read may still be in flight when the removal lands); a
 * consumer that is not showing it simply ignores it.
 *
 * EVERY ID IS KEPT FOR THE WHOLE SESSION - there is deliberately NO cap and NO eviction. The
 * Home feed's frozen baseline and `ownPostStore` can still hold a removed post's view (see WHAT IT
 * HOLDS), and this set is the ONLY thing that keeps it from rendering: forgetting an id would
 * quietly put a taken-down post back on the next update. Retention is cheap and bounded by the
 * thing that fills it - a takedown is a deliberate staff act, a handful per exercise, and an id
 * is an opaque GUID - and the set dies with the session (`reset()` on sign-out).
 */

/** Every id taken down this session; never trimmed (header: "EVERY ID IS KEPT"). */
let removed: ReadonlySet<string> = new Set()

const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of [...listeners]) listener()
}

/** The removed ids. A stable snapshot: the identity changes only when the set does. */
function getAll(): ReadonlySet<string> {
  return removed
}

/** True when `postId` has been taken down in this session. */
function has(postId: string): boolean {
  return removed.has(postId)
}

/**
 * Records `postId` as taken down and wakes subscribers. Idempotent (a repeat is a no-op
 * and wakes nobody — the server's takedown is idempotent too, and a push can follow the
 * console's own call); an empty or non-string id is ignored. An id is never forgotten
 * before `reset()`.
 */
function add(postId: string): void {
  addAll([postId])
}

/** {@link removedPosts.add} for several ids, waking the subscribers once. */
function addAll(postIds: readonly string[]): void {
  const fresh = postIds.filter(
    id => typeof id === 'string' && id.length > 0 && !removed.has(id),
  )
  if (fresh.length === 0) return
  removed = new Set([...removed, ...fresh])
  notify()
}

/** Registers a change listener (fires when the set changes); returns an unsubscribe. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Forgets every removed id WITHOUT notifying (Gate-2 B L-3). The sign-out path
 * (`core/auth/endSession`) calls this, and sign-out unmounts every consumer a moment later.
 * Notifying here would be a blocking update that can commit once, with the set empty, BEFORE
 * the router's (transition) navigation to /login does - re-rendering a taken-down post for a
 * frame. Silent is safe: the ids are unique server GUIDs and the server omits removed posts,
 * and a consumer that outlives the reset (a test, a tab that stays) reads the new, empty
 * snapshot on its next render (`useSyncExternalStore` re-reads `getAll()` every render).
 * Listeners stay: they are the mounted components', which unmount themselves.
 */
function reset(): void {
  if (removed.size === 0) return
  removed = new Set()
}

/** Test-only: forgets every removed id and drops all listeners. */
function resetForTests(): void {
  removed = new Set()
  listeners.clear()
}

/** The module-singleton removed-post store. See the module header for the contract. */
export const removedPosts = {
  getAll,
  has,
  add,
  addAll,
  subscribe,
  reset,
  resetForTests,
}

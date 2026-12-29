/**
 * features/social/explore/exploreFeedStore.ts
 * ---------------------------------------------------------------------------
 * THE SHARED EXPLORE BASELINE (demo-polish F6, fold of Gate-1 M1/M3). One live,
 * bounded copy of the newest top-level posts that EVERY Explore consumer reads —
 * the right-rail Trending panel and search box, and the Explore page's own. A
 * participant-world, hook-free module; `useExploreFeed.ts` is its React binding.
 *
 * WHY IT IS NOT A MOUNT-TIME SNAPSHOT. The right rail is persistent: it mounts at
 * sign-in and stays for the session. If Trending read the same frozen baseline the
 * main feed does (`useFeed`), the rail would show sign-in-time trends all session,
 * and the demo's `#WaterIssues` surge — posts landing minutes after sign-in — would
 * never move it. So this store keeps itself current: it reads the feed ONCE
 * (`resolveFeed`, top-level only) and then folds in every arrival from the shared
 * arrival source.
 *
 * OBSERVER / READ-ONLY SESSIONS DO NOT STREAM (D1-011). `useFeedStream` and
 * `useThread` never open the arrival transport for a mount without interactive
 * affordances (`affordancesAvailable(variant)` false), so neither does this store: a
 * consumer subscribes with `{ stream: false }` and the store does the one baseline READ
 * but never subscribes to, starts or stops the shared arrival source. The rail then
 * shows the trends as of that read (an observer is a passive view; the read still
 * happens so Trending and search are not blank). The stream flag is part of the
 * consumer's scope key (`useExploreFeed.ts`), so a change of it restarts cleanly.
 *
 * REFRESH (exercise-portal story 10). A run with no stream is a still picture, so a
 * consumer that needs it to move may call `refresh()`: one more read, whose page REPLACES
 * the baseline (new posts appear; posts no longer listed leave). A streaming run is never
 * replaced - `refresh()` then only reports what the server lists. Nothing calls it on its
 * own. CARRY-OVER: the baseline is shared, so in a read-only session a refresh asked for by
 * the portal also moves Social's own Trending and search, which were still pictures before.
 * A refresh outranks the initial load: a load that answers after it is ignored.
 *
 * COALESCED. Callers share one read: while it is in flight, and for
 * {@link EXPLORE_REFRESH_REUSE_MS} after it settles (a failure is not reused; a read still
 * pending after {@link EXPLORE_REFRESH_ABANDON_MS} is no longer joined). A joiner gets a
 * read that may have started before it asked: a joined read may report a takedown one
 * period late, as an unshared read would; a stale page never un-blanks a post. `fresh`
 * asks for a read started now (after a reconnect, an older page could still list a
 * removed post); calls in the same tick share it.
 *
 * ONE READ, ONE CONNECTION, REF-COUNTED. However many components consume it:
 *   - the first consumer starts it (one feed read; one subscription to the app-wide
 *     `defaultFeedStreamSource` — the ref-counted, top-level-only narrowing of the
 *     shared arrival source, so no connection of its own is opened);
 *   - the last consumer leaving stops it, releasing the source and DROPPING the data
 *     (teardown is deferred one microtask, so a route change that unmounts one
 *     consumer and mounts another in the same commit — or React StrictMode's
 *     mount/unmount/mount — never restarts it).
 * Personas are NOT read here: the store holds `ParticipantPostView`s only, and the
 * channel's shared persona directory resolves authors for the consumers that need
 * them (search). Trending needs no author at all.
 *
 * BOUNDED + DEDUPED. At most {@link EXPLORE_FEED_CAP} (200) newest posts, by scenario
 * time (COR-053), deduplicated by id. The first copy of an id wins (an arrival that
 * the baseline read also returned is not doubled).
 *
 * BATCHED. Arrivals are collected and published together every
 * {@link EXPLORE_ARRIVAL_BATCH_MS}, so a 120-posts/min burst re-renders consumers a
 * couple of times a second, not once per post (NFR-002/SOC-071). The snapshot array
 * keeps its identity between batches, which is what lets Trending's memoized
 * computation run once per batch (or scenario minute), never per render.
 *
 * ISOLATION (COR-001 / XC-002). No client `exerciseId` goes anywhere: both the read
 * and the stream are session-scoped server-side. The store is keyed by a LOCAL scope
 * string (exercise + account) so a different session never reads the previous one's
 * data: a key change discards everything and starts clean, and the last consumer
 * leaving (sign-out unmounts the channel) discards it too. Everything it holds was
 * already narrowed to the participant-safe view (`toParticipantView`, or the arrival
 * source's own narrowing).
 *
 * FAILURE. A failed baseline read leaves the store in `error` (consumers show a text
 * state, never an empty "nothing is trending") and retries every
 * {@link EXPLORE_RETRY_MS} while anyone is still consuming it — the rail is
 * persistent, so one transient failure at sign-in must not blank it for the session.
 *
 * TAKEDOWN (demo-polish C5). A controller's takedown (`PostRemoved`, or the console's
 * own call in mock mode) is recorded in the session's `removedPosts` store. While the
 * store is running it listens to that store: every id recorded there is DROPPED from the
 * baseline and published at once (a removal is rare and deliberate, so it is not batched),
 * so a taken-down post leaves Trending and search without a reload — its hashtags stop
 * counting and it stops matching. An id already recorded when the baseline read lands, or
 * when an arrival is offered, is never admitted at all (the removal can beat the read).
 * The listener lives and dies with the run (`start`/`teardown`), so sign-out — which also
 * clears `removedPosts` — and the last consumer leaving both release it. The visibility
 * filter in `trending.ts` / `search.ts` still covers a post that arrives already marked
 * removed; this covers one removed AFTER it was loaded.
 */

import { toParticipantView, type ParticipantPostView, type Post } from '@/features/social'
import { compareNewestFirst, resolveFeed } from '../services/feedService'
import { defaultFeedStreamSource, type FeedStreamSource } from '../services/feedStreamSource'
import { heldPosts } from '../services/heldPosts'
import { removedPosts as sessionRemovedPosts } from '../services/removedPosts'

/** Most posts the baseline keeps (the newest-200 the contract serves). */
export const EXPLORE_FEED_CAP = 200
/** How long arrivals are collected before consumers are told. */
export const EXPLORE_ARRIVAL_BATCH_MS = 250
/** How long after a failed baseline read the next attempt is made. */
export const EXPLORE_RETRY_MS = 15_000

/** How long a settled refresh is handed to further callers. */
export const EXPLORE_REFRESH_REUSE_MS = 2_000
/** How long a pending refresh is joined before a new read is started. */
export const EXPLORE_REFRESH_ABANDON_MS = 10_000

export type ExploreFeedStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface ExploreFeedSnapshot {
  readonly status: ExploreFeedStatus
  /** Newest first, at most {@link EXPLORE_FEED_CAP}, unique by id. Stable between batches. */
  readonly posts: readonly ParticipantPostView[]
  /** The baseline read's failure, while `status === 'error'`. */
  readonly error: unknown
}

export interface ExploreFeedSubscribeOptions {
  /**
   * Whether the arrival transport may be started for this consumer. `false` for an
   * observer / read-only mount (D1-011): the baseline read only, no stream.
   */
  readonly stream?: boolean
}

export interface ExploreFeedStore {
  /**
   * Registers a consumer for `scopeKey` and (for the first one) starts the baseline.
   * Returns the idempotent release. Shape-compatible with `useSyncExternalStore`.
   *
   * `options.stream` (default `true`) says whether the store may open the shared arrival
   * transport. It is read when the baseline STARTS (the first consumer); consumers of one
   * scope share a session, so they agree, and the hook folds it into the scope key.
   */
  subscribe(
    scopeKey: string,
    listener: () => void,
    options?: ExploreFeedSubscribeOptions,
  ): () => void
  /** The current snapshot for `scopeKey` (the idle snapshot for any other scope). */
  getSnapshot(scopeKey: string): ExploreFeedSnapshot
  /**
   * Reads the newest page again and resolves with the ids it lists; rejects if the read
   * fails. While the run has no stream, the page replaces the baseline (header: REFRESH).
   * Calls are coalesced; `fresh` refuses a read started before this tick (header).
   */
  refresh(options?: { readonly fresh?: boolean }): Promise<readonly string[]>
  /** Drops everything immediately (tests, and sign-out paths that want it now). */
  reset(): void
}

/** The slice of the `removedPosts` store this one reads (a test injects its own). */
export type RemovedPostsSource = Pick<typeof sessionRemovedPosts, 'has' | 'subscribe'>

export interface CreateExploreFeedStoreOptions {
  /** The arrival source (default: the app-wide top-level-only `defaultFeedStreamSource`). */
  readonly source?: FeedStreamSource
  /** The taken-down post ids (default: the session's `removedPosts` store). */
  readonly removed?: RemovedPostsSource
  /** The baseline read (default: `resolveFeed`, top-level, All Posts). */
  readonly fetchFeed?: () => Promise<Post[]>
  readonly batchMs?: number
  readonly retryMs?: number
  readonly cap?: number
}

export const IDLE_SNAPSHOT: ExploreFeedSnapshot = Object.freeze({
  status: 'idle',
  posts: Object.freeze([]) as readonly ParticipantPostView[],
  error: undefined,
})

/** Newest first by scenario time (COR-053), ties by id so the order is total. */
function compareViews(a: ParticipantPostView, b: ParticipantPostView): number {
  const byTime = compareNewestFirst(a.scenarioTime, b.scenarioTime)
  if (byTime !== 0) return byTime
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** Builds a store. The app uses the singleton {@link exploreFeedStore}; tests build their own. */
export function createExploreFeedStore(
  options: CreateExploreFeedStoreOptions = {},
): ExploreFeedStore {
  const source = options.source ?? defaultFeedStreamSource
  const removed = options.removed ?? sessionRemovedPosts
  const fetchFeed = options.fetchFeed ?? (() => resolveFeed())
  const batchMs = options.batchMs ?? EXPLORE_ARRIVAL_BATCH_MS
  const retryMs = options.retryMs ?? EXPLORE_RETRY_MS
  const cap = options.cap ?? EXPLORE_FEED_CAP

  const listeners = new Set<() => void>()
  const byId = new Map<string, ParticipantPostView>()

  let holders = 0
  let generation = 0 // bumped by reset(): a release from before it must not touch the count
  let active = false
  let key: string | undefined
  let status: ExploreFeedStatus = 'idle'
  let failure: unknown
  let snapshot: ExploreFeedSnapshot = IDLE_SNAPSHOT
  let epoch = 0 // bumped on every start/teardown: a stale async result checks it
  let dirty = false
  let streaming = false // whether THIS run subscribed to / started the arrival source
  let asked = 0 // refresh reads started
  let applied = 0 // the newest refresh read applied: a slower, older one is ignored
  let unsubscribeSource: (() => void) | undefined
  let unsubscribeRemoved: (() => void) | undefined
  let releaseHeld: (() => void) | undefined
  let batchTimer: ReturnType<typeof setTimeout> | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined

  /** The refresh further callers may join (header: COALESCED). */
  let shared: {
    readonly read: Promise<readonly string[]>
    sameTick: boolean
    expiry: ReturnType<typeof setTimeout>
  } | undefined

  function dropShared(): void {
    if (shared !== undefined) clearTimeout(shared.expiry)
    shared = undefined
  }

  function notify(): void {
    for (const listener of [...listeners]) listener()
  }

  /** Rebuilds the published snapshot from `byId` (bounded, newest first) and tells everyone. */
  function publish(): void {
    dirty = false
    const sorted = [...byId.values()].sort(compareViews)
    if (sorted.length > cap) {
      for (const dropped of sorted.splice(cap)) byId.delete(dropped.id)
    }
    snapshot = { status, posts: sorted, error: failure }
    notify()
  }

  function scheduleBatch(): void {
    dirty = true
    if (batchTimer !== undefined || status !== 'ready') return
    batchTimer = setTimeout(() => {
      batchTimer = undefined
      if (active && dirty) publish()
    }, batchMs)
  }

  function onArrival(view: ParticipantPostView): void {
    if (!active || byId.has(view.id) || removed.has(view.id)) return
    byId.set(view.id, view)
    scheduleBatch()
  }

  /**
   * A takedown landed: forget every held post that is now removed, and (once the baseline
   * is ready) publish immediately so Trending and search stop counting it. An id this store
   * is not holding changes nothing and wakes nobody.
   */
  function onRemoved(): void {
    if (!active) return
    let dropped = false
    for (const id of [...byId.keys()]) {
      if (removed.has(id)) {
        byId.delete(id)
        dropped = true
      }
    }
    if (dropped && status === 'ready') publish()
  }

  function load(): void {
    const mine = epoch
    const before = applied
    status = status === 'error' ? 'loading' : status
    fetchFeed()
      .then(posts => {
        // Outranked: a refresh that answered first has a newer page than this.
        if (mine !== epoch || applied > before) return
        for (const post of posts) {
          const view = toParticipantView(post)
          if (!byId.has(view.id) && !removed.has(view.id)) byId.set(view.id, view)
        }
        status = 'ready'
        failure = undefined
        publish()
      })
      .catch((error: unknown) => {
        if (mine !== epoch || applied > before) return
        status = 'error'
        failure = error
        publish()
        retryTimer = setTimeout(() => {
          retryTimer = undefined
          if (mine !== epoch || !active) return
          load()
        }, retryMs)
      })
  }

  function start(scopeKey: string, stream: boolean): void {
    dropShared()
    active = true
    key = scopeKey
    epoch += 1
    byId.clear()
    dirty = false
    status = 'loading'
    failure = undefined
    snapshot = { status, posts: IDLE_SNAPSHOT.posts, error: undefined }
    // Takedowns are listened to for the whole run — even an observer / read-only consumer
    // (D1-011) with no arrival transport can be told in mock mode / by a same-tab console.
    unsubscribeRemoved = removed.subscribe(onRemoved)
    releaseHeld = heldPosts.register(() => byId.values())
    // Subscribe BEFORE the read so nothing that lands while it is in flight is lost;
    // duplicates between the two are removed by id. An observer / read-only consumer
    // (D1-011) opens no transport at all: the read below is all it gets.
    streaming = stream
    if (stream) {
      unsubscribeSource = source.subscribe(onArrival)
      void source.start().catch(() => {})
    }
    load()
    notify()
  }

  function teardown(): void {
    if (!active) return
    active = false
    epoch += 1
    dropShared()
    if (batchTimer !== undefined) clearTimeout(batchTimer)
    if (retryTimer !== undefined) clearTimeout(retryTimer)
    batchTimer = undefined
    retryTimer = undefined
    unsubscribeSource?.()
    unsubscribeSource = undefined
    unsubscribeRemoved?.()
    unsubscribeRemoved = undefined
    releaseHeld?.()
    releaseHeld = undefined
    // Only stop a source THIS run started: `stop()` is the shared transport's own
    // ref-count release, so stopping one we never started would drop another user's hold.
    if (streaming) source.stop()
    streaming = false
    byId.clear()
    key = undefined
    status = 'idle'
    failure = undefined
    snapshot = IDLE_SNAPSHOT
    dirty = false
  }

  function readPage(): Promise<readonly string[]> {
    const mine = epoch
    const turn = (asked += 1)
    return fetchFeed().then(posts => {
      if (mine === epoch && active && !streaming && turn > applied) {
        applied = turn
        byId.clear()
        for (const post of posts) {
          const view = toParticipantView(post)
          if (!removed.has(view.id)) byId.set(view.id, view)
        }
        if (retryTimer !== undefined) clearTimeout(retryTimer)
        retryTimer = undefined
        status = 'ready'
        failure = undefined
        publish()
      }
      return posts.map(post => post.id)
    })
  }

  function refresh(options?: { readonly fresh?: boolean }): Promise<readonly string[]> {
    if (shared !== undefined && (options?.fresh !== true || shared.sameTick)) return shared.read
    const read = readPage()
    dropShared()
    const entry = { read, sameTick: true, expiry: setTimeout(() => {
      if (shared === entry) shared = undefined
    }, EXPLORE_REFRESH_ABANDON_MS) }
    shared = entry
    queueMicrotask(() => {
      entry.sameTick = false
    })
    read.then(
      () => {
        if (shared !== entry) return
        clearTimeout(entry.expiry)
        entry.expiry = setTimeout(() => {
          if (shared === entry) shared = undefined
        }, EXPLORE_REFRESH_REUSE_MS)
      },
      () => {
        if (shared === entry) dropShared()
      },
    )
    return read
  }

  return {
    refresh,
    subscribe(scopeKey, listener, subscribeOptions) {
      // A different session/exercise must never see the previous one's posts.
      if (active && key !== scopeKey) teardown()
      listeners.add(listener)
      holders += 1
      if (!active) start(scopeKey, subscribeOptions?.stream ?? true)

      const mine = generation
      let released = false
      return () => {
        if (released || mine !== generation) return
        released = true
        listeners.delete(listener)
        holders -= 1
        if (holders > 0) return
        // Deferred: a same-commit unmount + mount (route change, StrictMode) re-acquires
        // before this runs and keeps the baseline alive.
        queueMicrotask(() => {
          if (holders === 0) teardown()
        })
      }
    },
    getSnapshot(scopeKey) {
      return active && key === scopeKey ? snapshot : IDLE_SNAPSHOT
    },
    reset() {
      generation += 1
      holders = 0
      listeners.clear()
      dropShared()
      teardown()
    },
  }
}

/** The app-wide Explore baseline. */
export const exploreFeedStore: ExploreFeedStore = createExploreFeedStore()

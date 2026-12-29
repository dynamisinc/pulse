/**
 * features/social/hooks/useFeedStream.ts
 * ---------------------------------------------------------------------------
 * The buffered "▲ N new posts" pill's DATA hook (feature: feeds-discovery,
 * story 04; SOC-083, NFR-001/002/003, SOC-071, COR-001, XC-002, D1-005/011).
 * Participant world (Pulse Social skin) — no UI, no COBRA.
 *
 * THE DECISION IT IMPLEMENTS (D1-005). Real-time arrivals must NOT insert into
 * or scroll the feed the reader is looking at (that was the interim
 * feeds-discovery/07 UX, now superseded — see `useFeed.ts`). Instead they are
 * BUFFERED here; the page shows a sticky pill with the count; tapping the pill
 * drains the buffer and prepends the posts (Feed's job). Until the tap, the
 * reader's scroll position is never touched (AC1/AC2).
 *
 * WHAT IT DOES
 *   - Subscribes to a `FeedStreamSource` (the shared SignalR transport live, or
 *     the in-tab `postStore` under mock data — see `services/feedStreamSource`)
 *     and starts/stops it on mount/unmount.
 *   - Buffers each arriving `ParticipantPostView` in a BOUNDED buffer and
 *     exposes only `newCount` (the count) as render state — it never renders,
 *     nor materialises a DOM node per, a buffered post. `loadBuffered()` drains
 *     and RETURNS the buffer (Feed resolves authors + prepends).
 *
 * BURST / BOUNDING (NFR-002, SOC-071). The buffer is a bounded ring capped at
 * {@link FEED_STREAM_BUFFER_CAP}: when full, the OLDEST buffered post is evicted
 * to admit the newest, so memory cannot grow without limit at 120 posts/min and
 * `newCount` cannot exceed the cap. The count is the ONLY thing that re-renders
 * on arrival (a tiny state update the pill's `aria-live="polite"` region
 * coalesces — see `NewPostsPill`); the posts themselves stay inert in a ref
 * until the reader taps. The pill's own display caps the number to `99+`.
 *
 * SCOPE FILTERING — THE OPTIONAL `admit` PREDICATE (#91).
 * A source is deliberately author-agnostic: it delivers EVERY arrival in the
 * exercise. A Following-scoped mount must not count posts by accounts the
 * reader does not follow, so the caller may pass `admit(post) => boolean`,
 * applied at the moment a post is OFFERED to the buffer:
 *   - a post the predicate rejects is never buffered, never counted, and never
 *     recorded in the dedup id set — it is as if it had never arrived, so the
 *     pill's number and what `loadBuffered()` hands back always agree exactly
 *     (a "3 new posts" pill drains to exactly 3 posts);
 *   - omitting `admit` admits EVERYTHING — the All Posts path is byte-identical
 *     to the pre-filter behaviour (no predicate, no extra call, no new state).
 * The filter is applied HERE rather than at drain time on purpose: filtering on
 * drain would let the count promise posts the drain then throws away, which is
 * the dishonest-pill bug this option exists to prevent.
 *
 * DISABLED = INERT (D1-011, COR-015). In an observer / read-only session the
 * caller passes `enabled: false`; the hook then NEVER starts the source,
 * subscribes to nothing, keeps `newCount` at 0, and `loadBuffered()` returns
 * `[]`. Nothing streams, so there is nothing for the (hidden) pill to announce.
 * On an `enabled` true→false transition the buffer is also CLEARED (posts, id
 * set, and count), so a later re-enable without a full remount starts clean
 * rather than resurfacing stale pre-disable arrivals.
 *
 * DISCARDING ARRIVALS AFTER THE FACT (demo-polish F4). `admit` only sees a post at
 * the moment it arrives. The author's OWN post can arrive before the app knows
 * its id (the SignalR echo can beat the 201 response), so by the time it is
 * registered as "mine" the echo is already buffered and counted. `discard(ids)`
 * removes named posts from the buffer and lowers the count to match, keeping the
 * pill's number honest (a "1 new post" pill whose only post is the reader's own
 * would load nothing).
 *
 * KEEPING A POST THE DRAIN COULD NOT RENDER (fix/noise-new-posts-clock). `loadBuffered()`
 * drains everything, but the caller may be unable to render some of it yet — a post whose
 * author is not in the cached persona cast (a persona created after the page loaded). Such a
 * post must not vanish with the count the reader was shown, so the caller hands it back via
 * `requeue(posts)`: it goes back at the OLD end of the buffer (it arrived before anything
 * buffered since the drain), the id set and `newCount` follow, and the cap still evicts the
 * oldest. The pill's number therefore stays equal to what a drain would return, exactly.
 *
 * POSTS THE STREAM NEVER DELIVERED (feeds-discovery/08, #345). The buffer is not always all of
 * what arrived: it evicts past its cap, and posts published while the live connection was down
 * (or not up yet) are not replayed. Loading only the buffer would then leave a hole between the
 * new posts and the feed below, which "Load older posts" could not reach, since that starts from
 * the bottom. `missedPosts()` says when that may be so, and `<Feed>` reads a fresh first page
 * instead. `beginCatchUp()` is called before that read and returns what to call once it lands, so
 * anything missed DURING the read still counts.
 *
 * `onRecovered` runs when a lost connection is back, so `<Feed>` can offer what was missed straight
 * away. Otherwise a reader learns of it only when the next post raises the pill.
 *
 * ISOLATION (COR-001) / XC-002. The hook adds no `exerciseId` and never widens
 * a post's shape — it moves already-narrowed `ParticipantPostView`s from the
 * source into a buffer and back out. Both guarantees are inherited from the
 * source (see `services/feedStreamSource`), never re-opened here.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ParticipantPostView } from '@/features/social'
import {
  defaultFeedStreamSource,
  type FeedStreamSource,
  type FeedTransportMode,
} from '../services/feedStreamSource'
import { useHeldPosts } from './useHeldPosts'

/**
 * Bounded-buffer cap (SOC-071). At the NFR-002 stress load (120 posts/min) this
 * holds ~100s of unattended arrivals before evicting; the display caps at `99+`
 * long before, so a larger cap would buy the reader nothing but memory. Chosen
 * as the single documented overflow bound — keep newest, drop oldest.
 */
export const FEED_STREAM_BUFFER_CAP = 200

export interface UseFeedStreamOptions {
  /**
   * Whether the stream runs. `false` (observer / read-only, D1-011) makes the
   * hook fully inert — no source start, no subscription, `newCount` stays 0.
   */
  readonly enabled: boolean
  /**
   * The new-post source. Defaults to the app-wide `defaultFeedStreamSource`
   * (SignalR live, `postStore` under mock). Injectable for tests; MUST be a
   * stable reference across renders (a module singleton or a `useMemo`) — it is
   * an effect dependency, so a new value each render would re-subscribe.
   */
  readonly source?: FeedStreamSource
  /**
   * Optional arrival filter (#91). Called with each post the
   * source delivers; `false` drops it entirely — not buffered, not counted, not
   * remembered (see the module header). OMITTED ⇒ every arrival is admitted.
   *
   * MUST be a stable reference across renders, for the same reason `source`
   * must: it is an effect dependency, so a new value each render would
   * unsubscribe/re-subscribe (and, on the live transport, tear down and restart
   * the shared-connection subscription) on every render. Build it with a
   * `useCallback` whose own dependencies are stable — a predicate that reads its
   * changing data out of a ref (as `<Feed>` does with the viewer's followed set)
   * stays stable forever AND stays current, so a mid-session change to what the
   * predicate admits costs no re-subscribe at all. Changing its identity does
   * NOT clear the buffer: posts already admitted under the previous predicate
   * remain buffered and counted, which keeps the count honest about what was
   * actually accepted.
   */
  readonly admit?: (post: ParticipantPostView) => boolean
  /** Called when a lost connection is back (module header). MUST be stable, like `source`. */
  readonly onRecovered?: () => void
}

export interface UseFeedStreamResult {
  /** Count of buffered posts waiting behind the pill (0 = nothing to show). */
  readonly newCount: number
  /**
   * Drains and returns the buffered posts (newest-first), clearing the buffer
   * and resetting `newCount` to 0. The caller resolves their authors and
   * prepends them to the reading stream (AC2). Stable identity.
   */
  loadBuffered(): ParticipantPostView[]
  /**
   * Removes the named posts from the buffer (if buffered) and lowers `newCount`
   * to match. Ids that are not buffered are ignored. Stable identity. Used by
   * `<Feed>` to drop the echo of the reader's own post that arrived before the
   * post was registered as theirs (see the module header).
   */
  discard(ids: readonly string[]): void
  /**
   * Puts posts a drain returned (newest-first, as `loadBuffered()` hands them back) but the
   * caller could not render yet back into the buffer, keeping `newCount` honest. Posts already
   * buffered are ignored; the cap still applies (oldest evicted). Stable identity.
   */
  requeue(posts: readonly ParticipantPostView[]): void
  /** Whether posts may have arrived that the buffer does not hold (module header). Stable. */
  missedPosts(): boolean
  /**
   * Call before reading the feed again; call the result when the read has landed. It returns the
   * ids that were already waiting when the read began. Stable.
   */
  beginCatchUp(): () => ReadonlySet<string>
  /** The current transport mode (informational; fallback is transparent, NFR-003). */
  readonly mode: FeedTransportMode
}

/**
 * Buffers real-time post arrivals behind the "new posts" pill. See the module
 * header for the full contract.
 */
export function useFeedStream({
  enabled,
  source = defaultFeedStreamSource,
  admit,
  onRecovered,
}: UseFeedStreamOptions): UseFeedStreamResult {
  // The buffer + its id-set live in refs: buffered posts are NOT render state
  // (only their count is), so admitting one must not force a full re-render of
  // anything but the pill's number (NFR-002/SOC-071).
  const bufferRef = useRef<ParticipantPostView[]>([])
  const bufferedIdsRef = useRef<Set<string>>(new Set())
  useHeldPosts(() => bufferRef.current)
  const [newCount, setNewCount] = useState(0)

  // What the stream had missed when the feed was last read: evictions since then, and the state
  // of the live connection at that moment.
  const evictedRef = useRef(0)
  const readAtRef = useRef({ live: true, gaps: 0 })

  const beginCatchUp = useCallback(() => {
    const readAt = { live: source.mode === 'realtime', gaps: source.gaps ?? 0 }
    const evicted = evictedRef.current
    const waiting = new Set(bufferedIdsRef.current)
    return () => {
      readAtRef.current = readAt
      evictedRef.current -= evicted
      return waiting
    }
  }, [source])

  const missedPosts = useCallback(() =>
    evictedRef.current > 0 ||
    !readAtRef.current.live ||
    readAtRef.current.gaps !== (source.gaps ?? 0), [source])

  // The feed's first read is issued in this same commit, before the source is started below.
  useEffect(() => {
    if (enabled) beginCatchUp()()
  }, [enabled, beginCatchUp])

  useEffect(() => {
    if (!enabled) {
      // Disabled transition (D1-011, Copilot #301 round-2). The prior enabled
      // run's cleanup has already unsubscribed + stopped the source; ALSO drop
      // any buffered arrivals here so a later RE-enable (without a full remount)
      // starts clean rather than resurfacing stale pre-disable posts and
      // inflating the count. Harmless no-op on a first-mount / already-empty
      // disabled state (empty buffer, `setNewCount(0)` bails out on the same
      // value). The `enabled ? newCount : 0` return still reports 0 while off.
      bufferRef.current = []
      bufferedIdsRef.current.clear()
      setNewCount(0)
      return
    }

    const unsubscribe = source.subscribe(post => {
      // Scope filter (#91) FIRST, before the dedup set and the
      // buffer: a rejected post leaves no trace at all, so it can never inflate
      // the count the reader is shown, and a post that only becomes admissible
      // later (e.g. the reader follows its author, then it is re-delivered) is
      // not blocked by a stale dedup entry.
      if (admit !== undefined && !admit(post)) return

      // Guard against a post the source somehow re-delivers (the transports
      // already dedup; this keeps the buffer's own invariant regardless).
      if (bufferedIdsRef.current.has(post.id)) return

      const buffer = bufferRef.current
      buffer.push(post)
      bufferedIdsRef.current.add(post.id)

      // Bounded ring (SOC-071): evict the oldest to admit the newest once full.
      if (buffer.length > FEED_STREAM_BUFFER_CAP) {
        evictedRef.current += 1
        const evicted = buffer.shift()
        if (evicted !== undefined) bufferedIdsRef.current.delete(evicted.id)
      }

      // Only the count is render state — a cheap update the pill's polite
      // region coalesces; the posts stay inert until the reader taps.
      setNewCount(buffer.length)
    })

    // Fail-soft start: a source that cannot start simply yields no stream — the
    // feed still works. Swallow a rejected `start()` so it never becomes an
    // unhandled promise rejection (which has crashed vitest worker teardown in
    // this repo). Defence in depth: the shipped realtime source already degrades
    // to polling internally (NFR-003) and the mock source resolves, so only a
    // pathological/future source could reject here.
    void source.start().catch(() => {})

    return () => {
      unsubscribe()
      source.stop()
    }
  }, [enabled, source, admit])

  useEffect(() => {
    if (!enabled || onRecovered === undefined) return
    return source.subscribeRecovered?.(onRecovered)
  }, [enabled, source, onRecovered])

  const loadBuffered = useCallback((): ParticipantPostView[] => {
    // Drain newest-first: the buffer is filled in arrival order, and new posts
    // land at the TOP of the feed (D1-005), so hand them back newest-first.
    const drained = bufferRef.current.slice().reverse()
    bufferRef.current = []
    bufferedIdsRef.current.clear()
    setNewCount(0)
    return drained
  }, [])

  const discard = useCallback((ids: readonly string[]): void => {
    if (ids.length === 0 || bufferRef.current.length === 0) return
    const doomed = new Set(ids)
    const kept = bufferRef.current.filter(post => !doomed.has(post.id))
    if (kept.length === bufferRef.current.length) return
    for (const id of doomed) bufferedIdsRef.current.delete(id)
    bufferRef.current = kept
    setNewCount(kept.length)
  }, [])

  const requeue = useCallback((posts: readonly ParticipantPostView[]): void => {
    if (posts.length === 0) return
    // The buffer is oldest-first, `posts` newest-first: restore them to the OLD end.
    const returning = posts
      .filter(post => !bufferedIdsRef.current.has(post.id))
      .reverse()
    if (returning.length === 0) return
    let next = [...returning, ...bufferRef.current]
    for (const post of returning) bufferedIdsRef.current.add(post.id)
    if (next.length > FEED_STREAM_BUFFER_CAP) {
      evictedRef.current += next.length - FEED_STREAM_BUFFER_CAP
      for (const evicted of next.slice(0, next.length - FEED_STREAM_BUFFER_CAP)) {
        bufferedIdsRef.current.delete(evicted.id)
      }
      next = next.slice(next.length - FEED_STREAM_BUFFER_CAP)
    }
    bufferRef.current = next
    setNewCount(next.length)
  }, [])

  return {
    newCount: enabled ? newCount : 0,
    loadBuffered,
    discard,
    requeue,
    missedPosts,
    beginCatchUp,
    mode: source.mode,
  }
}

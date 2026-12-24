/**
 * features/social/hooks/useFeed.ts
 * ---------------------------------------------------------------------------
 * The All Posts / Following feed data hook (feature: feeds-discovery, story 01
 * "All Posts" + story 02 "Following"; SOC-080, SOC-081, COR-001, COR-053,
 * XC-002, NFR-002/003). Participant world (Pulse Social skin) — no UI, no
 * COBRA.
 *
 * Orchestrates the two reads the feed needs and runs them through the story's
 * convergence (`assembleFeedView`, in `../services/feedService`):
 *
 *   1. `resolveFeed(scope)` — the swappable post read seam (mock adapter
 *      reading `postStore` today; a live `GET /api/feed[?scope=following]`
 *      returning `ParticipantPostDto[]` when `USE_MOCK_DATA` is false — see
 *      `feedService.ts`). Wrapped in a thin `useState`/`useEffect` loader
 *      mirroring `usePersonas` (ordinary cacheable data; a later refactor may
 *      lift both onto React Query, the project default).
 *   2. `usePersonas()`  — the participant-safe cast read path. NEVER
 *      `personaById`/`SEEDED_PERSONAS` (mock-only, fail-open — banned on a
 *      shipped participant surface).
 *
 * WHO READS THE CAST (`useFeedWithCast`). `usePersonas()` is a per-caller fetch with
 * no shared cache, so every `useFeed()` costs its own `GET /personas`. That is fine for
 * a surface that has no cast yet (`<Feed>`, `<HashtagFeed>`), but a surface that
 * ALREADY holds the channel's cast (`<Profile>`, via `useSocialDirectory()`) would
 * be paying for a second read -- and holding its own loading state open on it. The
 * body therefore lives in `useFeedWithCast(scope, cast)`, which takes the cast from
 * the caller; `useFeed(scope)` is exactly `useFeedWithCast(scope, usePersonas())`, so
 * every existing `useFeed()` call site behaves identically.
 *
 * SCOPE (story 02, SOC-081): `useFeed(scope)` defaults to `'all'` — every
 * existing call site (`useFeed()`) is unaffected. Passing `'following'` re-runs
 * the same load effect against the SAME seam with a different `scope`, so
 * switching scopes is just a re-fetch, not a second code path.
 *
 * COR-015 IS ENFORCED IN THIS HOOK, NOT ONLY IN THE CALLER (WR-005 fold,
 * Gate-1 #88/#121). An earlier revision left the "read-only/no-persona
 * sessions default to All Posts" guard entirely to `<Feed>` and DOCUMENTED
 * that as making a future integration mistake unable to violate the rule —
 * which wasn't true: this hook is exported from the feature barrel
 * (`features/social/index.ts`), so a future component could call
 * `useFeed('following')` directly, skip `<Feed>` (and its guard) entirely,
 * and serve an observer/no-persona session the empty Following feed. The
 * guard now lives HERE too, reading the session itself — the SAME
 * `!isReadOnly && personaId !== undefined` predicate `<Feed>` and
 * `useReaction`'s `canReact` both use — so `'following'` degrades to `'all'`
 * for such a session regardless of which component asked for it. `<Feed>`
 * still computes its OWN `effectiveScope` for its labeling/telemetry
 * (`feedEntityId`, the empty-state copy) — passing an already-resolved
 * `'all'` through this hook's guard a second time is a no-op, so existing
 * behavior is unchanged; only a caller that bypasses `<Feed>` sees a
 * difference, and the difference is that the rule now actually holds. An
 * empty result for a genuinely-honored `'following'` (no follow edges)
 * resolves as an empty `posts` array with `loading: false, error: undefined`
 * — the honest "nothing to show" state, not a fallback to `'all'`.
 *
 * THE BASELINE IS WHATEVER `resolveFeed()` RETURNS (UAT fix — the prior build
 * discarded the resolved value and re-read `postStore.getPosts()` instead,
 * which meant a LIVE `/feed` response was silently thrown away and every
 * participant feed rendered the in-memory mock store regardless of what the
 * backend actually persisted). There is no separate "read the store after the
 * fact" step any more: `usePostPages` holds the array `resolveFeed()`
 * resolved with, so this works identically in both modes — mock mode's
 * adapter happens to source that array from `postStore.getPosts()`; live
 * mode's response comes straight off the wire. Consumers of this hook never
 * need to know which.
 *
 * FROZEN READING STREAM (feeds-discovery/04, SOC-083; supersedes the interim
 * /07 auto-insert). The hook resolves the baseline ONCE and then FREEZES it:
 * it does NOT subscribe to `postStore` (or anything else) after that, so a
 * post appended/arriving after mount never moves, reorders, or slides into the
 * rows the reader is looking at. That is the deliberate D1-005 decision:
 * real-time arrivals BUFFER behind the "▲ N new posts" pill (`useFeedStream` +
 * `<NewPostsPill>`, wired in `<Feed>`, sourced from the shared SignalR
 * `PostReceived` push in live mode) and enter the stream only when the reader
 * taps the pill — the reader's scroll position is never touched for them
 * (AC1/AC2). This hook owns ONLY the frozen baseline; the pill layer owns
 * everything that arrives afterwards.
 *
 * PAGED (feeds-discovery/08, #345). The baseline is the newest {@link FEED_PAGE_SIZE} posts;
 * `loadMore()` adds the next page to `older`, below the reader. `refresh()` swaps in a fresh
 * newest page, for when the pill knows it missed posts. Both happen only on a press, so the
 * stream stays frozen.
 *
 * XC-002 is unchanged: `assembleFeedView`/`toParticipantView` stay the sole
 * narrowing, so the baseline's provenance is stripped on read.
 *
 * The mapped `PostView[]` is memoized on `{posts, personas}`, so the array AND
 * each row object keep a STABLE identity across re-renders that don't change
 * either input (e.g. the feed-view telemetry effect, or a future new-post
 * arrival elsewhere). That stability is what lets the memoized feed row skip
 * re-rendering under burst (NFR-002/SOC-071) and lets a windowing layer drop in
 * later without reshaping this flow.
 *
 * ISOLATION (COR-001): neither read takes a client `exerciseId` — the session
 * binds the exercise, query scoping is server-side.
 */

import { useCallback, useMemo } from 'react'
import { useSession } from '@/core/auth'
import { usePersonas, type UsePersonasResult } from '@/features/personas'
import type { PostView } from '@/features/social'
import { resolveFeed, type FeedScope } from '../services/feedService'
import type { PostPageRequest } from '../services/postPaging'
import { useAssembledPages } from './useAssembledPages'
import { usePostPages, type UsePostPagesResult } from './usePostPages'

export interface UseFeedResult {
  /** The newest page of the exercise's public posts, newest first, as participant-safe views. */
  readonly posts: readonly PostView[]
  /** The older pages the reader has loaded, below `posts`. */
  readonly older: readonly PostView[]
  /** True until BOTH the posts and the persona cast have resolved. */
  readonly loading: boolean
  /** First error from either read, or `undefined`. */
  readonly error: unknown
  /** True while an older page can still be asked for. */
  readonly hasMore: boolean
  readonly loadingMore: boolean
  readonly loadMoreFailed: boolean
  readonly loadMore: () => void
  /** Reads a fresh newest page into `posts` (see `usePostPages`). */
  readonly refresh: UsePostPagesResult['refresh']
}

/** Posts in the feed's first page and in each older one. */
export const FEED_PAGE_SIZE = 50

const NO_POSTS: readonly PostView[] = []

/**
 * The persona cast a feed is converged against: the exact shape `usePersonas()` returns
 * (and a superset of it is fine -- `SocialDirectory` is passed as-is). `loading` and
 * `error` are folded into the feed's own, so a cast that has not landed yet never reads as
 * an empty feed.
 */
export type FeedCast = UsePersonasResult

/**
 * Resolves a feed for a component: raw posts (for `scope`, default `'all'`) +
 * the persona cast, converged into the `PostView[]` `<Feed>` renders. See the
 * module header — `<Feed>` still decides which scope to REQUEST (and owns the
 * labeling/telemetry that follows from it), but this hook enforces the
 * COR-015 "read-only/no-persona sessions never get 'following'" rule itself
 * too (WR-005 fold), so it cannot be sidestepped by a caller that skips
 * `<Feed>`. Reads the cast itself (`usePersonas()`); a caller that already holds
 * one should use {@link useFeedWithCast} instead.
 */
export function useFeed(scope: FeedScope = 'all'): UseFeedResult {
  return useFeedWithCast(scope, usePersonas())
}

/**
 * {@link useFeed} with the persona cast supplied by the caller rather than read by the
 * hook: it issues no `GET /personas` of its own. The caller owns where the cast comes
 * from (exercise-scoped by the session, COR-001); this hook only converges the posts
 * against it and folds its `loading`/`error` into the result.
 */
export function useFeedWithCast(scope: FeedScope, cast: FeedCast): UseFeedResult {
  const { personas, loading: personasLoading, error: personasError } = cast
  const session = useSession()

  // COR-015 (WR-005 fold): the SAME `!isReadOnly && personaId !== undefined`
  // predicate `<Feed>` and `useReaction`'s `canReact` use, applied here too —
  // a read-only/no-persona session's requested `'following'` degrades to
  // `'all'` regardless of which component asked. Re-applying it to an
  // ALREADY-resolved `'all'` (the normal `<Feed>` call path) is a no-op.
  const canUseFollowing = !session.isReadOnly && session.personaId !== undefined
  const effectiveScope: FeedScope = scope === 'following' && !canUseFollowing ? 'all' : scope

  // A change of scope is a change of source: `usePostPages` drops the old posts and reads again.
  const fetchPage = useCallback(
    (page: PostPageRequest) => resolveFeed(effectiveScope, { page }),
    [effectiveScope],
  )
  const {
    pages, newestPages, loading, error, hasMore, loadingMore, loadMoreFailed, loadMore, refresh,
  } = usePostPages(fetchPage, FEED_PAGE_SIZE)
  const views = useAssembledPages(pages, personas)
  // After a catch-up that kept the old pages, the old first page stays part of `posts`: its rows
  // stay in the same list, so they are not rebuilt and keep a like made since they were read.
  const posts = useMemo(
    () => (newestPages > 1 ? views.slice(0, newestPages).flat() : views[0] ?? NO_POSTS),
    [views, newestPages],
  )
  const older = useMemo(() => views.slice(Math.max(newestPages, 1)).flat(), [views, newestPages])

  return {
    posts,
    older,
    loading: loading || personasLoading,
    error: error ?? personasError,
    hasMore,
    loadingMore,
    loadMoreFailed,
    loadMore,
    refresh,
  }
}

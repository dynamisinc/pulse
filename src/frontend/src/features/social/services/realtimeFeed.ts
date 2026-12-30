/**
 * features/social/services/realtimeFeed.ts
 * ---------------------------------------------------------------------------
 * The social feed's consumer of the shared real-time transport (feature:
 * social-api, story 03; SOC-083, NFR-003, XC-002, COR-053). It turns the
 * hub's `PostReceived` pushes into a stream of participant-safe posts, and —
 * when the hub is unreachable or a drop outlasts the reconnect window — falls
 * back to POLLING `resolveFeed()` (`GET /feed`) so "real time" is never
 * silently, permanently lost (NFR-003). It recovers to push transport
 * automatically once the hub returns.
 *
 * This ships the TRANSPORT only. The buffered "▲ N new posts" pill UX,
 * scroll-preservation and hover-to-pause are `feeds-discovery/04`'s
 * `useFeedStream()` (the documented first consumer) — NOT built here. This
 * module surfaces individual, deduped, participant-safe posts; the pill layers
 * on top later.
 *
 * XC-002. Every surfaced post is a participant-safe `ParticipantPostView`.
 * Pushed payloads are validated and rebuilt field-by-field (never spread), and
 * polled `Post`s are narrowed through the sole sanctioned `toParticipantView`
 * — so `origin`/`actingHumanId`/`createdWallClock`/`injectId` can never reach a
 * caller.
 *
 * CONTRACT v2 (demo-polish F2). A `PostReceived` payload is the full
 * `ParticipantPostView` minus `viewer`, so the rebuild also KEEPS the two v2
 * members a live post needs to render: `media` (photos / the inline video) and
 * `inReplyTo` ("Replying to @handle"). Both are rebuilt key-by-key like every
 * other field: a malformed `media` ENTRY (no id/kind/url/alt, a wrong-typed
 * size, an unknown kind) is DROPPED and the rest of the post is still delivered —
 * a bad attachment never crashes the stream or hides the post — and a malformed
 * `inReplyTo` is omitted. Nothing is spread, so a stray provenance key riding
 * inside a media entry or the reply object is dropped too (XC-002). `viewer` is
 * never copied (it is absent on broadcasts by contract). Whether a media `url` is
 * safe to RENDER is not decided here — the media components allow-list it
 * (`components/media/safeMediaUrl.ts`).
 *
 * CONTRACT v2 (demo-polish C5): `PostRemoved`. The same hub also pushes `PostRemoved
 * { postId }` when a controller takes a post down (B6, implementation.md §1.5.5). It is
 * validated the same way — the payload is rebuilt as `{ postId }` ONLY (a non-object, a
 * missing / non-string / empty id, or a stray provenance key riding along never reaches a
 * subscriber) — and surfaced through `subscribeRemoved`. This module decides nothing about
 * WHAT to do with a removal and cannot know which ids any surface is showing, so it
 * surfaces every well-formed id; a consumer that is not showing the post ignores it. The
 * app-wide singleton is wired (bottom of the file) to record each id in the session's
 * `removedPosts` store, which is what `<Feed>` and the Explore baseline react to. A removal
 * is a push-only fact: while the transport is POLLING there is no `PostRemoved`, and the
 * post simply stops being returned by the next read (the server omits it). What that misses,
 * `removalCatchUp` (wired at the bottom too) finds once the connection is back.
 *
 * DEMO-FEEDBACK DF-7 (story 07): `PostPinChanged`. When a controller pins a post for everyone
 * (or clears it) the hub pushes `PostPinChanged { postId, pinnedForAll }` to the exercise group.
 * It is validated like `PostRemoved` - rebuilt as exactly `{ postId, pinnedForAll }` (a
 * non-object, an empty / non-string id or a non-boolean flag is dropped, and nothing else the
 * wire carried rides along; never who pinned it) - and surfaced through `subscribePinChanged`,
 * the FROZEN name story 08 (the console's live world) also uses. `PostReceived` keeps the post's
 * `pinnedForAll` flag when it is `true`; `viewer` is still never copied from a broadcast (it
 * would be someone else's state). Like a removal, a pin change is push-only: while polling there
 * is none, and the next read of the Pinned tab carries the truth.
 *
 * DEMO-FEEDBACK DF-33 (story 20): `PostEdited`. An edit publishes one exercise-group push
 * `{ postId, text, edited: { count, scenarioTime }, version }` (`version` = `count`, monotonic per
 * post). It is validated strictly by `toPostEditedEvent` (non-empty string id, string text,
 * `edited.count` a positive integer, `edited.scenarioTime` a parseable ISO instant, `version`
 * equal to the count; anything else is dropped), rebuilt key by key, and surfaced through
 * `subscribeEdited`. The app-wide singleton is wired (bottom of the file) to `editedPostsStore`,
 * which is version-gated so a stale or replayed frame is dropped. Push-only, like a pin change.
 * DEMO-FEEDBACK DF-17 / DF-18 (story 14): `PostEngagementChanged`. After a like / repost changes
 * state, or a reply lands, the hub pushes `PostEngagementChanged { postId, counts { reply, repost,
 * like }, version }` to the exercise group. It is validated STRICTLY - a non-empty string `postId`,
 * three non-negative integer counts and a non-negative integer `version`; anything else (a missing
 * or negative count, a fractional or non-number version, a non-object) is dropped - and rebuilt as
 * a fresh literal from those keys only (never `viewer`, `active` or who reacted). It is surfaced
 * through `subscribeEngagementChanged`, a SEPARATE `EngagementChangeSource` interface shaped like
 * `PinChangeSource`, so every existing `RealtimeFeed` fake keeps compiling. The app-wide default
 * source (`defaultEngagementChangeSource`: this transport live, the mock adapter under
 * `USE_MOCK_DATA`) is wired at the bottom of this file into `postCountsStore`, the version-gated
 * store every post card reads. Push-only, like a removal: while polling there is none, and the next
 * read of a surface carries the numbers.
 *
 * IDENTITY CHANGE (COR-001). Two things happen when the identity on the tab changes (sign-out,
 * every sign-in; `resetClientSession()` runs both):
 *
 * (1) The shared connection is STOPPED - it is joined to ONE identity's exercise groups for
 * life. A consumer that is still started then hears `Disconnected` with reason `'stopped'`. That
 * is NOT "auto-reconnect exhausted": it is not degraded and there is nothing to poll around, and
 * giving up would leave the next identity with a feed that never goes real-time again. So the
 * feed RE-ATTACHES: it asks the connection to start again, which builds a fresh connection on
 * whatever token is then current with this feed's handlers still registered, and only falls back
 * to polling if THAT fails. Not after a sign-out: with no token stored there is nothing to attach
 * as (an empty-token negotiate is one pointless 401), so it waits for the next screen's start().
 * A start that the stop OVERTOOK can settle late - the real library rejects it only once the old
 * negotiate returns, possibly after the re-attach has connected - so a failed start never
 * degrades the feed to polling while the connection is in fact up.
 *
 * (2) The feed's OWN identity-scoped state is forgotten (`resetForSession()`, registered with
 * `core/auth/sessionReset` at the bottom of this module). `seenIds` and `baselined` describe
 * what the previous identity's page held, and `pollInFlight` / a `GET /feed` still on the wire
 * belong to its token. Left alone, B's first degraded poll would emit B's whole page as "new"
 * (a spurious "N new posts" pill), A's late answer (the shared api client has no request
 * timeout) would be delivered into B's stream, and A's in-flight flag would block B's polls
 * until it landed. The reset bumps `pollGeneration`, so a poll answers only into the generation
 * that issued it; clears the flag, the baseline and the dedup set; and the next degraded poll
 * baselines silently. It does NOT touch subscriptions or timers: a feed that is still mounted
 * keeps running and simply re-baselines on its next poll, and an unmounted one starts clean.
 *
 * TESTABILITY (NFR-003 fallback + recovery). `createRealtimeFeed({ connection,
 * fetchFeed, pollIntervalMs, reconnectWindowMs })` lets RTL inject a fake
 * connection (to force "hub unreachable → polling" and "recover") and a fake
 * feed source, with short timings, using fake timers. The app uses the shared
 * `realtimeFeed` singleton bound to the shared `realtimeConnection`.
 *
 * World: participant (Pulse Social skin) — pure service module, no UI, no
 * COBRA, no wall-clock (COR-053; scenario time rides on each post untouched).
 */

import { getAccessToken, isPageIdentityCurrent } from '@/core/auth/tokenStore'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { registerSessionReset } from '@/core/auth/sessionReset'
import { HubConnectionState, realtimeConnection } from '@/core/realtime/connection'
import type { RealtimeConnection, RealtimeStateReason } from '@/core/realtime/connection'
import { parseMediaAssetView } from '@/core/media/mediaGuards'
import { queryClient } from '@/core/services/queryClient'
import { toParticipantView } from '@/features/social'
import type { ParticipantPostView, Post, PostInReplyTo, PostMedia } from '@/features/social'
import { resolveFeed } from './feedService'
import { heldPosts } from './heldPosts'
import { PERSONA_TIMELINE_KEY } from './personaPostsService'
import { createRemovalCatchUp } from './removalCatchUp'
import { removedPosts } from './removedPosts'
import { narrowLinkPreview } from './narrowLinkPreview'
import { editedPostsStore, type PostEditedEvent } from '../edit/editedPostsStore'
import { postCountsStore } from './postCountsStore'
import { mockEngagementChanges } from './mockEngagementChanges'

/** The hub event carrying a newly-persisted post. Mirrors `SignalRFeedBroadcaster`'s constant. */
const POST_RECEIVED_EVENT = 'PostReceived'

/** The hub event carrying a taken-down post's id (B6). Mirrors the broadcaster's constant. */
const POST_REMOVED_EVENT = 'PostRemoved'

/** The hub event carrying an exercise pin change (DF-7). Mirrors the broadcaster's constant. */
const POST_PIN_CHANGED_EVENT = 'PostPinChanged'

/** The hub event carrying an edited post (DF-33). Mirrors the broadcaster's constant. */
const POST_EDITED_EVENT = 'PostEdited'
/** The hub event carrying a post's new shown counts (DF-17). Mirrors the broadcaster's constant. */
const POST_ENGAGEMENT_CHANGED_EVENT = 'PostEngagementChanged'

/** Default polling cadence while degraded (NFR-003 fallback). */
const DEFAULT_POLL_INTERVAL_MS = 5000

/** Default bounded window a reconnect episode may run before we degrade to polling (NFR-003). */
const DEFAULT_RECONNECT_WINDOW_MS = 15000

/** Which transport is currently delivering posts. */
export type FeedTransportMode = 'connecting' | 'realtime' | 'polling'

/** A subscriber that receives each newly-observed participant-safe post. */
export type PostStreamHandler = (post: ParticipantPostView) => void

/** A taken-down post, as surfaced to subscribers: the id and NOTHING else (B6's whole payload). */
export interface PostRemovedEvent {
  readonly postId: string
}

/** A subscriber that receives each validated `PostRemoved`. */
export type PostRemovedHandler = (event: PostRemovedEvent) => void

/**
 * An exercise pin change (DF-7), as surfaced to subscribers: the post id and the new
 * pinned-for-everyone flag, NOTHING else (never who pinned it or when).
 */
export interface PostPinChangedEvent {
  readonly postId: string
  readonly pinnedForAll: boolean
}

/** A subscriber that receives each validated `PostPinChanged`. */
export type PostPinChangedHandler = (event: { postId: string; pinnedForAll: boolean }) => void

/**
 * The exercise-pin surface of the feed transport (demo-feedback story 07). A separate
 * interface - not a new member of {@link RealtimeFeed} - so every existing `RealtimeFeed`
 * fake keeps compiling; the app-wide {@link realtimeFeed} and {@link createRealtimeFeed}
 * implement both.
 */
export interface PinChangeSource {
  /**
   * Registers a handler for each validated `PostPinChanged { postId, pinnedForAll }` push.
   * Returns an idempotent unsubscribe. Push-only (see the module header). FROZEN name:
   * story 08 subscribes through it.
   */
  subscribePinChanged(
    handler: (e: { postId: string; pinnedForAll: boolean }) => void,
  ): () => void
}

/**
 * A post's new shown counts (DF-17), as surfaced to subscribers: the post id, the three counts and
 * the database-derived `version` (DF-18), NOTHING else (never who reacted, never `active`).
 */
export interface PostEngagementChangedEvent {
  readonly postId: string
  readonly counts: { readonly reply: number; readonly repost: number; readonly like: number }
  readonly version: number
}

/** A subscriber that receives each validated `PostEngagementChanged`. */
export type PostEngagementChangedHandler = (event: PostEngagementChangedEvent) => void

/**
 * The live-engagement surface of the feed transport (demo-feedback story 14). Shaped like
 * {@link PinChangeSource}: a separate interface - not a new member of {@link RealtimeFeed} - so
 * every existing `RealtimeFeed` fake keeps compiling. The app-wide default is
 * {@link defaultEngagementChangeSource}.
 */
export interface EngagementChangeSource {
  /**
   * Registers a handler for each validated `PostEngagementChanged { postId, counts, version }`
   * push. Returns an idempotent unsubscribe. Push-only (see the module header).
   */
  subscribeEngagementChanged(handler: PostEngagementChangedHandler): () => void
}

/**
 * The edit surface of the feed transport (demo-feedback story 20). Separate from
 * {@link RealtimeFeed} for the same reason as {@link PinChangeSource}.
 */
export interface PostEditSource {
  /** Registers a handler for each validated `PostEdited` push. Idempotent unsubscribe. */
  subscribeEdited(handler: (event: PostEditedEvent) => void): () => void
}

/** The social feed's real-time consumer surface. */
export interface RealtimeFeed {
  /** Registers a handler for each newly-observed post. Returns an idempotent unsubscribe. */
  subscribe(handler: PostStreamHandler): () => void
  /**
   * Registers a handler for each validated `PostRemoved { postId }` push (a controller
   * took the post down). Returns an idempotent unsubscribe. Push-only: nothing is
   * delivered while the transport is polling (see the module header).
   */
  subscribeRemoved(handler: PostRemovedHandler): () => void
  /**
   * Starts the transport (attempts real-time, degrades to polling on failure).
   * Resolves once running.
   */
  start(): Promise<void>
  /** Stops the transport and releases all timers/subscriptions. */
  stop(): void
  /** The active transport mode. */
  readonly mode: FeedTransportMode
  /** How many times the live connection has been lost or regained (`FeedStreamSource.gaps`). */
  readonly gaps?: number
  /** Calls `handler` each time the live connection is back after a loss. Idempotent unsubscribe. */
  subscribeRecovered?(handler: () => void): () => void
}

/**
 * A {@link RealtimeFeed} that can also forget the identity it served. Kept off `RealtimeFeed`
 * itself: consumers and their test fakes never need it, only the session-reset registration.
 */
export interface SessionResettableFeed
  extends RealtimeFeed, PinChangeSource, EngagementChangeSource, PostEditSource {
  /**
   * The session is ending: forget everything scoped to the identity that is leaving - the
   * dedup set, the polling baseline, the in-flight poll flag - and make any `GET /feed` still on
   * the wire answer into the void. Synchronous; never throws; touches no subscription or timer.
   */
  resetForSession(): void
}

/** Options for {@link createRealtimeFeed} — overrides used by tests. */
export interface CreateRealtimeFeedOptions {
  /** The shared connection to consume (defaults to the app-wide `realtimeConnection`). */
  readonly connection?: RealtimeConnection
  /** The polling-fallback data source (defaults to `resolveFeed`/`GET /feed`). */
  readonly fetchFeed?: () => Promise<Post[]>
  /** Polling cadence, ms (default {@link DEFAULT_POLL_INTERVAL_MS}). */
  readonly pollIntervalMs?: number
  /** Reconnect window before degrading to polling, ms (default 15000). */
  readonly reconnectWindowMs?: number
}

/** One `media` entry rebuilt from its contract keys, or `null` when it is malformed. */
function toPostMedia(entry: unknown): PostMedia | null {
  // The asset keys (id, kind, url, posterUrl, width, height, durationSec) are parsed and
  // REBUILT by the shared guard: null on an optional member is absent, a wrong type fails.
  const asset = parseMediaAssetView(entry)
  if (asset === undefined) return null
  // `alt` is REQUIRED on every attachment (NFR-001) — an entry without one is malformed.
  const { alt } = entry as Record<string, unknown>
  if (typeof alt !== 'string' || alt.trim().length === 0) return null
  return { ...asset, alt }
}

/**
 * The valid entries of a payload's `media`, or `undefined` when there are none.
 * A non-array `media`, or one whose every entry is malformed, yields `undefined`
 * (the key is omitted); a partly-malformed array keeps just the good entries.
 */
function toPostMediaList(value: unknown): PostMedia[] | undefined {
  if (!Array.isArray(value)) return undefined
  const media: PostMedia[] = []
  for (const entry of value) {
    const item = toPostMedia(entry)
    if (item !== null) media.push(item)
  }
  return media.length > 0 ? media : undefined
}

/** A payload's `inReplyTo` rebuilt from its two contract keys, or `undefined` when malformed. */
function toInReplyTo(value: unknown): PostInReplyTo | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { postId, authorHandle } = value as Record<string, unknown>
  if (typeof postId !== 'string' || postId.length === 0) return undefined
  if (typeof authorHandle !== 'string' || authorHandle.length === 0) return undefined
  return { postId, authorHandle }
}

/**
 * Validates a raw `PostReceived` payload and rebuilds it as a participant-safe
 * `ParticipantPostView`. Returns `null` (dropped, never cast blindly) for any
 * out-of-shape payload. Builds a fresh literal from the known-safe fields only
 * — it never spreads the payload, so no stray provenance key can ride along
 * (XC-002 defence in depth; the server already omits them). The contract-v2
 * members `media` and `inReplyTo` are kept when well-formed (see the module header).
 */
function toParticipantPostView(payload: unknown): ParticipantPostView | null {
  if (typeof payload !== 'object' || payload === null) return null
  const {
    id, authorPersonaId, text, scenarioTime, counts, media, inReplyTo, pinnedForAll, linkPreview,
  } = payload as Record<string, unknown>
  if (
    typeof id !== 'string' || id.length === 0 ||
    typeof authorPersonaId !== 'string' || authorPersonaId.length === 0 ||
    typeof text !== 'string' ||
    typeof scenarioTime !== 'string' || scenarioTime.length === 0 ||
    typeof counts !== 'object' || counts === null
  ) {
    return null
  }
  const { reply, repost, like } = counts as Record<string, unknown>
  if (typeof reply !== 'number' || typeof repost !== 'number' || typeof like !== 'number') {
    return null
  }

  const mediaList = toPostMediaList(media)
  const replyTo = toInReplyTo(inReplyTo)
  // Story 18 (Gate-1 M-2): a paired post keeps its link card live (a malformed one is dropped).
  const card = narrowLinkPreview(linkPreview)
  return {
    id,
    authorPersonaId,
    text,
    scenarioTime,
    counts: { reply, repost, like },
    ...(mediaList !== undefined ? { media: mediaList } : {}),
    ...(replyTo !== undefined ? { inReplyTo: replyTo } : {}),
    ...(card !== undefined ? { linkPreview: card } : {}),
    // DF-7: `true` or absent - a `false` / malformed flag is simply not pinned.
    ...(pinnedForAll === true ? { pinnedForAll: true as const } : {}),
  }
}

/**
 * Validates a raw `PostRemoved` payload and rebuilds it as `{ postId }`. Returns `null`
 * (dropped, never cast blindly) for anything but an object with a non-empty string
 * `postId`. A fresh literal from the one known key — never a spread — so nothing else the
 * wire carried can ride along (XC-002 defence in depth). The id is opaque: it is NOT
 * required to be a GUID (the mock backend's ids are not).
 */
function toPostRemovedEvent(payload: unknown): PostRemovedEvent | null {
  if (typeof payload !== 'object' || payload === null) return null
  const { postId } = payload as Record<string, unknown>
  if (typeof postId !== 'string' || postId.length === 0) return null
  return { postId }
}

/**
 * Validates a raw `PostEdited` payload (DF-33) and rebuilds it field by field; `null` (dropped)
 * for anything malformed. `version` must equal `edited.count` (the contract), the count must be a
 * positive integer and the scenario time a parseable ISO instant. Never a spread (XC-002).
 */
export function toPostEditedEvent(payload: unknown): PostEditedEvent | null {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null
  const { postId, text, edited, version } = payload as Record<string, unknown>
  if (typeof postId !== 'string' || postId.length === 0) return null
  if (typeof text !== 'string') return null
  if (typeof edited !== 'object' || edited === null || Array.isArray(edited)) return null
  const { count, scenarioTime } = edited as Record<string, unknown>
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) return null
  if (typeof scenarioTime !== 'string' || Number.isNaN(Date.parse(scenarioTime))) return null
  if (version !== count) return null
  return { postId, text, edited: { count, scenarioTime }, version: count }
}

/**
 * Validates a raw `PostPinChanged` payload and rebuilds it as `{ postId, pinnedForAll }`.
 * Returns `null` (dropped) for anything but an object with a non-empty string `postId` and a
 * boolean `pinnedForAll`. A fresh literal from the two known keys - never a spread (XC-002).
 */
function toPostPinChangedEvent(payload: unknown): PostPinChangedEvent | null {
  if (typeof payload !== 'object' || payload === null) return null
  const { postId, pinnedForAll } = payload as Record<string, unknown>
  if (typeof postId !== 'string' || postId.length === 0) return null
  if (typeof pinnedForAll !== 'boolean') return null
  return { postId, pinnedForAll }
}

/** A non-negative integer (a count or a version): finite, whole, and not below zero. */
function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/**
 * Validates a raw `PostEngagementChanged` payload STRICTLY and rebuilds it as
 * `{ postId, counts: { reply, repost, like }, version }`. Returns `null` (dropped) for anything
 * but an object with a non-empty string `postId`, a `counts` object holding three non-negative
 * integers and a non-negative integer `version`. A fresh literal from the known keys - never a
 * spread - so nothing else the wire carried (a `viewer`, an `active`, an actor) rides along.
 */
export function toPostEngagementChangedEvent(payload: unknown): PostEngagementChangedEvent | null {
  if (typeof payload !== 'object' || payload === null) return null
  const { postId, counts, version } = payload as Record<string, unknown>
  if (typeof postId !== 'string' || postId.length === 0) return null
  if (typeof counts !== 'object' || counts === null) return null
  const { reply, repost, like } = counts as Record<string, unknown>
  if (
    !isNonNegativeInteger(reply) ||
    !isNonNegativeInteger(repost) ||
    !isNonNegativeInteger(like)
  ) {
    return null
  }
  if (!isNonNegativeInteger(version)) return null
  return { postId, counts: { reply, repost, like }, version }
}

/**
 * Drives the feed transport: real-time by default, polling fallback while
 * degraded, automatic recovery. See the module header for the guarantees.
 */
class RealtimeFeedController implements SessionResettableFeed {
  private readonly connection: RealtimeConnection
  private readonly fetchFeed: () => Promise<Post[]>
  private readonly pollIntervalMs: number
  private readonly reconnectWindowMs: number
  private readonly handlers = new Set<PostStreamHandler>()
  private readonly removedHandlers = new Set<PostRemovedHandler>()
  private readonly pinChangedHandlers = new Set<PostPinChangedHandler>()
  private readonly editedHandlers = new Set<(event: PostEditedEvent) => void>()
  private readonly engagementHandlers = new Set<PostEngagementChangedHandler>()
  private readonly recoveredHandlers = new Set<() => void>()
  private readonly seenIds = new Set<string>()
  private currentMode: FeedTransportMode = 'connecting'
  private gapCount = 0
  /** Set while a lost connection is not back yet. */
  private lost = false
  private baselined = false
  private started = false
  private pollInFlight = false
  /**
   * Bumped by `resetForSession()`. A poll captures it before awaiting `fetchFeed()` and answers
   * only into the generation that issued it, so an answer for a previous identity is dropped.
   */
  private pollGeneration = 0
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private reconnectWindowTimer: ReturnType<typeof setTimeout> | null = null
  private unsubscribePush: (() => void) | null = null
  private unsubscribeRemoved: (() => void) | null = null
  private unsubscribePinChanged: (() => void) | null = null
  private unsubscribeEdited: (() => void) | null = null
  private unsubscribeEngagement: (() => void) | null = null
  private unsubscribeState: (() => void) | null = null

  constructor(options: CreateRealtimeFeedOptions = {}) {
    this.connection = options.connection ?? realtimeConnection
    this.fetchFeed = options.fetchFeed ?? resolveFeed
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
    this.reconnectWindowMs = options.reconnectWindowMs ?? DEFAULT_RECONNECT_WINDOW_MS
  }

  get mode(): FeedTransportMode {
    return this.currentMode
  }

  get gaps(): number {
    return this.gapCount
  }

  subscribe(handler: PostStreamHandler): () => void {
    this.handlers.add(handler)
    let active = true
    return () => {
      if (!active) return
      active = false
      this.handlers.delete(handler)
    }
  }

  subscribeRemoved(handler: PostRemovedHandler): () => void {
    this.removedHandlers.add(handler)
    let active = true
    return () => {
      if (!active) return
      active = false
      this.removedHandlers.delete(handler)
    }
  }

  subscribePinChanged(handler: PostPinChangedHandler): () => void {
    this.pinChangedHandlers.add(handler)
    let active = true
    return () => {
      if (!active) return
      active = false
      this.pinChangedHandlers.delete(handler)
    }
  }

  subscribeEngagementChanged(handler: PostEngagementChangedHandler): () => void {
    this.engagementHandlers.add(handler)
    let active = true
    return () => {
      if (!active) return
      active = false
      this.engagementHandlers.delete(handler)
    }
  }

  subscribeRecovered(handler: () => void): () => void {
    this.recoveredHandlers.add(handler)
    return () => {
      this.recoveredHandlers.delete(handler)
    }
  }

  subscribeEdited(handler: (event: PostEditedEvent) => void): () => void {
    this.editedHandlers.add(handler)
    let active = true
    return () => {
      if (!active) return
      active = false
      this.editedHandlers.delete(handler)
    }
  }

  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    this.currentMode = 'connecting'

    this.unsubscribePush = this.connection.subscribe(POST_RECEIVED_EVENT, payload => {
      this.handlePush(payload)
    })
    this.unsubscribeRemoved = this.connection.subscribe(POST_REMOVED_EVENT, payload => {
      this.handleRemovedPush(payload)
    })
    this.unsubscribePinChanged = this.connection.subscribe(POST_PIN_CHANGED_EVENT, payload => {
      this.handlePinChangedPush(payload)
    })
    this.unsubscribeEdited = this.connection.subscribe(POST_EDITED_EVENT, payload => {
      this.handleEditedPush(payload)
    })
    this.unsubscribeEngagement = this.connection.subscribe(
      POST_ENGAGEMENT_CHANGED_EVENT,
      payload => {
        this.handleEngagementPush(payload)
      },
    )
    // Opened during a loss: its return is worth announcing here too.
    this.lost = this.connection.lost === true
    this.unsubscribeState = this.connection.onStateChange((state, reason) => {
      this.handleStateChange(state, reason)
    })

    try {
      await this.connection.start()
      this.enterRealtime()
    } catch {
      // Hub unreachable on first connect (NFR-003) — degrade to polling immediately.
      this.degradeAfterFailedStart()
    }
  }

  resetForSession(): void {
    this.pollGeneration += 1
    this.pollInFlight = false
    this.seenIds.clear()
    this.baselined = false
    this.lost = false
  }

  stop(): void {
    this.started = false
    this.clearReconnectWindow()
    this.stopPolling()
    if (this.unsubscribePush !== null) {
      this.unsubscribePush()
      this.unsubscribePush = null
    }
    if (this.unsubscribeRemoved !== null) {
      this.unsubscribeRemoved()
      this.unsubscribeRemoved = null
    }
    if (this.unsubscribePinChanged !== null) {
      this.unsubscribePinChanged()
      this.unsubscribePinChanged = null
    }
    if (this.unsubscribeEngagement !== null) {
      this.unsubscribeEngagement()
      this.unsubscribeEngagement = null
    }
    if (this.unsubscribeEdited !== null) {
      this.unsubscribeEdited()
      this.unsubscribeEdited = null
    }
    if (this.unsubscribeState !== null) {
      this.unsubscribeState()
      this.unsubscribeState = null
    }
  }

  private handleStateChange(state: HubConnectionState, reason?: RealtimeStateReason): void {
    if (!this.started) return
    // Coming back counts too: a feed read while the connection was down is itself out of date.
    this.gapCount += 1
    switch (state) {
      case HubConnectionState.Connected:
        this.enterRealtime()
        this.announceRecovered()
        break
      case HubConnectionState.Reconnecting:
        this.lost = true
        this.armReconnectWindow()
        break
      case HubConnectionState.Disconnected:
        if (reason === 'stopped') {
          this.reattach()
        } else {
          this.lost = true
          this.enterPolling()
        }
        break
      default:
        break
    }
  }

  /**
   * The shared connection was stopped ON PURPOSE (the session's identity changed), not lost:
   * start it again rather than degrade (see the module header). The connection builds a fresh
   * connection on the then-current token and re-attaches this feed's handlers, so nothing is
   * re-subscribed here. Success arrives as `Connected` (and is also handled here, for a
   * connection that does not emit it); failure falls back to polling, whose recovery driver
   * keeps retrying. A polling feed keeps its timer running meanwhile - it is the safety net
   * until the connection is back.
   */
  private reattach(): void {
    this.clearReconnectWindow()
    if (this.currentMode === 'realtime') this.currentMode = 'connecting'
    // A sign-out: logout() has already cleared the tokens (it runs synchronously right after the
    // reset, ahead of this microtask), so there is no identity to attach as. Negotiating with an
    // empty token would only earn a 401 on /hubs/exercise/negotiate; the next screen's start()
    // connects, on the next identity's token. The screens are unmounting anyway.
    if (getAccessToken() === null) return
    this.connection.start().then(
      () => {
        if (this.started) this.enterRealtime()
      },
      () => {
        this.degradeAfterFailedStart()
      },
    )
  }

  /**
   * A `connection.start()` this feed made has rejected. Normally that means the hub is
   * unreachable and the feed polls (NFR-003) - but a start that `stop()` overtook is rejected
   * only once its old negotiate returns, which can be AFTER a re-attach has connected. Polling
   * on top of a live connection would never end (the poll loop only restarts the connection when
   * it is `Disconnected`), so if the connection is up the feed is simply real-time. A feed that
   * has been stopped meanwhile does nothing (no poll timer may outlive `stop()`).
   */
  private degradeAfterFailedStart(): void {
    if (!this.started) return
    if (this.connection.state === HubConnectionState.Connected) {
      this.enterRealtime()
      return
    }
    this.enterPolling()
  }

  private enterRealtime(): void {
    this.clearReconnectWindow()
    this.stopPolling()
    this.currentMode = 'realtime'
  }

  /** Tells consumers the stream has a hole that is now worth filling. */
  private announceRecovered(): void {
    if (!this.lost) return
    this.lost = false
    for (const handler of [...this.recoveredHandlers]) {
      try {
        handler()
      } catch {
        // Isolated: one consumer's failure must not starve the others.
      }
    }
  }

  private enterPolling(): void {
    this.clearReconnectWindow()
    this.currentMode = 'polling'
    if (this.pollTimer !== null) return
    this.pollTimer = setInterval(() => {
      void this.pollTick()
    }, this.pollIntervalMs)
    // Kick an immediate tick so the fallback (and the recovery driver) start
    // without waiting a full interval.
    void this.pollTick()
  }

  private armReconnectWindow(): void {
    if (this.reconnectWindowTimer !== null) return
    this.reconnectWindowTimer = setTimeout(() => {
      this.reconnectWindowTimer = null
      // The reconnect episode outlasted the bounded window — degrade to polling until it recovers.
      if (this.connection.state !== HubConnectionState.Connected) {
        this.enterPolling()
      }
    }, this.reconnectWindowMs)
  }

  private clearReconnectWindow(): void {
    if (this.reconnectWindowTimer !== null) {
      clearTimeout(this.reconnectWindowTimer)
      this.reconnectWindowTimer = null
    }
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
  }

  private async pollTick(): Promise<void> {
    // In-flight guard: setInterval fires on a fixed cadence and does not await the
    // async tick, so a fetchFeed() slower than pollIntervalMs would otherwise let ticks
    // overlap — two concurrent polls could both observe baselined === false and race the
    // dedup/baseline state. Skip a tick while one is still running; the next cadence retries.
    if (this.pollInFlight) return
    // Self-heal: polling is the fallback for a connection that is NOT up. If it is up, whatever
    // degraded the feed has since been overtaken (a late-rejecting start), so stop polling.
    if (this.connection.state === HubConnectionState.Connected) {
      this.enterRealtime()
      return
    }
    this.pollInFlight = true
    const generation = this.pollGeneration
    try {
      // Recovery driver: while degraded, keep trying to re-establish real-time. A
      // successful start() emits Connected via onStateChange → we return to push transport.
      if (this.connection.state === HubConnectionState.Disconnected) {
        void this.connection.start().catch(() => {
          // Still unreachable — remain in polling; the next tick retries.
        })
      }

      try {
        const posts = await this.fetchFeed()
        // The session ended while this read was on the wire: it is the PREVIOUS identity's
        // page, and the baseline/dedup state it would land in is the next one's. Drop it.
        if (generation !== this.pollGeneration) return
        this.handlePoll(posts)
      } catch {
        // Feed fetch failed while degraded — remain in polling; the next tick retries.
      }
    } finally {
      // Only the generation that set the flag may clear it: a stale tick finishing late must not
      // release the flag a newer tick (the next identity's) is holding.
      if (generation === this.pollGeneration) this.pollInFlight = false
    }
  }

  private handlePush(payload: unknown): void {
    const view = toParticipantPostView(payload)
    if (view === null) return
    this.deliverNew(view)
  }

  private handleRemovedPush(payload: unknown): void {
    const event = toPostRemovedEvent(payload)
    if (event === null) return
    // A handler that throws must not starve the others (or the transport's own callback).
    for (const handler of [...this.removedHandlers]) {
      try {
        handler(event)
      } catch {
        // Isolated: one consumer's failure is not the removal's failure.
      }
    }
  }

  private handlePinChangedPush(payload: unknown): void {
    const event = toPostPinChangedEvent(payload)
    if (event === null) return
    // Same isolation as a removal: one throwing consumer never starves the others.
    for (const handler of [...this.pinChangedHandlers]) {
      try {
        handler(event)
      } catch {
        // Isolated.
      }
    }
  }

  private handleEngagementPush(payload: unknown): void {
    const event = toPostEngagementChangedEvent(payload)
    if (event === null) return
    // Same isolation as a removal: one throwing consumer never starves the others.
    for (const handler of [...this.engagementHandlers]) {
      try {
        handler(event)
      } catch {
        // Isolated.
      }
    }
  }

  private handleEditedPush(payload: unknown): void {
    const event = toPostEditedEvent(payload)
    if (event === null) return
    for (const handler of [...this.editedHandlers]) {
      try {
        handler(event)
      } catch {
        // Isolated.
      }
    }
  }

  private handlePoll(posts: readonly Post[]): void {
    if (!this.baselined) {
      // First observation after degrading: adopt the current feed as the baseline
      // WITHOUT emitting — those posts are already rendered; the stream carries
      // only what arrives afterwards (this is transport dedup, not the 04 pill).
      for (const post of posts) this.seenIds.add(post.id)
      this.baselined = true
      return
    }
    for (const post of posts) this.deliverNew(toParticipantView(post))
  }

  private deliverNew(view: ParticipantPostView): void {
    if (this.seenIds.has(view.id)) return
    this.seenIds.add(view.id)
    for (const handler of this.handlers) handler(view)
  }
}

/**
 * Creates an isolated feed transport. The app uses {@link realtimeFeed}; tests use
 * this to inject fakes.
 */
export function createRealtimeFeed(
  options: CreateRealtimeFeedOptions = {},
): SessionResettableFeed {
  return new RealtimeFeedController(options)
}

/**
 * The app-wide social feed transport, bound to the shared `realtimeConnection`.
 * Lazy: no side effects until started.
 */
const appWideFeed = createRealtimeFeed()
export const realtimeFeed: RealtimeFeed & PinChangeSource & EngagementChangeSource
  & PostEditSource = appWideFeed

/**
 * The app-wide `PostEngagementChanged` source (DF-17): the shared hub transport above in a real
 * backend build, the mock adapter (`mockEngagementChanges`, which emits on a mock like / repost /
 * reply) under `USE_MOCK_DATA`. The notifications store and the counts wiring below read it;
 * tests inject a fake.
 */
export const defaultEngagementChangeSource: EngagementChangeSource = USE_MOCK_DATA
  ? mockEngagementChanges
  : realtimeFeed

// The app-wide feed is identity-scoped state living for the life of the TAB: forget it whenever the
// session ends (sign-out, every sign-in). A registration, not an import from `core/auth` into here
// - `resetClientSession()` runs it with the other registered resets. See the module header (H-1).
registerSessionReset(() => appWideFeed.resetForSession(), import.meta.hot)

// Every valid `PostRemoved` on the app-wide transport is recorded in the session's removed-post
// store (C5) — the one place `<Feed>` and the Explore baseline learn that a post must go. Wired
// here (not inside the controller) so an isolated `createRealtimeFeed()` in a test never writes to
// global state. It only registers a handler; it touches neither the network nor the connection.
realtimeFeed.subscribeRemoved(({ postId }) => removedPosts.add(postId))

// Every valid `PostEdited` on the app-wide transport lands in the version-gated edited-posts store
// (story 20): the one place `PostBody` / `PostHeader` / the Live world row learn a post's new text.
realtimeFeed.subscribeEdited(event => {
  editedPostsStore.apply(event)
})
// Every valid `PostEngagementChanged` from the default source lands in the version-gated counts
// store every post card reads (`usePostCounts`), so feed, thread, profile and Pinned cards all
// move without a reload. Wired here for the same reason as the removal store above: an isolated
// `createRealtimeFeed()` in a test never writes to global state.
defaultEngagementChangeSource.subscribeEngagementChanged(({ postId, counts, version }) => {
  postCountsStore.apply(postId, counts, version)
})

// Whenever the shared hub connection leaves `Connected` (a drop, a reconnect, an identity stop),
// the push stream has a gap: a frame held from before it may have missed changes, so it stops
// beating a fresher read when a card mounts (`postCountsStore.markGap`, Gate-1 M-3). Live builds
// only: the mock source has no connection and no gaps.
if (!USE_MOCK_DATA) {
  realtimeConnection.onStateChange(state => {
    if (state !== HubConnectionState.Connected) postCountsStore.markGap()
  })
  // `PostRemoved` is never replayed: ask which held posts went while it could not arrive.
  const catchUp = createRemovalCatchUp({
    connection: realtimeConnection,
    readPage: page => resolveFeed('all', { includeReplies: true, page }),
    held: heldPosts,
    removed: removedPosts,
    canRead: () => getAccessToken() !== null && isPageIdentityCurrent(),
    // A cached profile page nobody has open was not checked: read it again when it is opened.
    onCaughtUp: () =>
      queryClient.removeQueries({ queryKey: PERSONA_TIMELINE_KEY, type: 'inactive' }),
  })
  registerSessionReset(catchUp.reset, import.meta.hot)
}

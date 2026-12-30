/**
 * core/realtime/connection.ts
 * ---------------------------------------------------------------------------
 * The ONE shared real-time connection primitive (feature: social-api, story 03
 * "SignalR feed host"; SOC-083, NFR-003). A single, lazily-created
 * `@microsoft/signalr` `HubConnection` to the exercise hub (`/hubs/exercise`),
 * wrapped behind a small subscribe-by-event-name surface.
 *
 * SHARED, NOT FEED-ONLY. This is deliberately the transport, not a feed
 * consumer — it honours the "one connection, new handlers added to it"
 * precedent already anticipated by `overlayState.ts:17-19` ("overlay pushes …
 * will ultimately arrive over the shared SignalR connection — one connection,
 * new handlers added to it") and `useAlerts.ts:33` ("… plus a SignalR push").
 * Future consumers — the break-fiction/pause overlay, the alert bar,
 * live-monitoring's CTL-030 board, multi-controller presence — must
 * `subscribe(...)` here, NOT open a second connection.
 *
 * RECONNECTION. Built with `withAutomaticReconnect()`, so a transient drop
 * self-heals. Lifecycle transitions (reconnecting → reconnected, and the
 * terminal close once auto-reconnect is exhausted) are surfaced through
 * `onStateChange`, so a degraded-mode consumer (see
 * `features/social/services/realtimeFeed.ts`) can fall back to polling and
 * recover without knowing anything about SignalR internals.
 *
 * IDENTITY CHANGE: `stop()` (COR-001). The server joins a connection to its
 * `exercise:{id}` group (and the role-scoped groups) ONCE, in `OnConnectedAsync`,
 * from the token presented when the connection was made. A connection therefore
 * belongs to ONE identity for its whole life: if the identity on a tab changes
 * without a page reload (sign-out then sign-in as someone else; every
 * `completeSignIn`), a connection left running would keep delivering the PREVIOUS
 * identity's exercise to the new one. So this module registers a session reset
 * (`core/auth/sessionReset`, run by `resetClientSession()` on sign-out AND every
 * sign-in) that calls `stop()` on the shared connection:
 *   - the live `HubConnection` is ABANDONED synchronously (its handlers detached
 *     first, so a late frame from the old exercise can reach no one) and closed in
 *     the background; `state` reads `Disconnected` from that moment;
 *   - the registered `subscribe` handlers are kept in a registry here, not just on
 *     the `HubConnection`, so they survive: the NEXT `start()` builds a fresh
 *     `HubConnection`, re-attaches every handler and negotiates with whatever token
 *     the store holds THEN (the token factory is read per call);
 *   - `start()` never waits for the old connection to finish closing, so a slow or
 *     hung teardown can never block the new identity's connection;
 *   - a stop that overtakes a `start()` in flight rejects that start and makes sure
 *     the half-made connection is closed too, so nothing is left connected on the
 *     old token;
 *   - listeners hear `Disconnected` with reason `'stopped'` (once, and only if a
 *     connection was actually up or coming up) so a consumer can tell a deliberate
 *     stop from "auto-reconnect exhausted" and re-attach instead of giving up.
 *
 * TERMINAL CLOSE THAT IS NOT A SIGN-OUT (#856). Since the ASP.NET Core servicing update the server
 * refuses a long-poll/SSE request whose user differs from its negotiate request (403), so a
 * connection can end for good (auto-reconnect exhausted) while the session is still signed in.
 * The connection rebuilds ONCE with the current token. The attempt budget is spent when the
 * rebuild is made and is refilled only after a connection has stayed Connected for
 * `STABLE_CONNECTION_MS` (a reconnecting episode cancels that timer), so a hub that accepts and
 * then drops us cannot make a loop: at most one IMMEDIATE rebuild per window, then the paced
 * tries below. No rebuild unless THIS page's sign-in is the stored one (fail closed), none for a
 * connection a deliberate `stop()` abandoned, and a failed rebuild announces the loss only if it
 * is still the current connection. The dead connection and its start memo are dropped BEFORE
 * listeners hear the close, so a listener that calls `start()` straight away builds a fresh
 * connection instead of reviving the dead one.
 *
 * AN OUTAGE THAT OUTLASTS ALL THAT. SignalR reconnects for a minute, and never retries a FIRST
 * start that failed. After either, this module keeps trying by itself, about every 5 seconds and
 * at once on `online` or when the tab becomes visible, until it is connected. Consumers need no
 * recovery driver of their own (a page without the social feed has none, and its alert bar stayed
 * frozen until a reload). It tries only while THIS page's sign-in is the stored one (another tab
 * may have replaced it: COR-001) and somebody is subscribed (not just passively), never after
 * `stop()` or during an exercise switch. Every try is an ordinary `start()`, so one a consumer
 * makes meanwhile joins it: there is never a second attempt or connection. A failed try is not
 * announced: listeners hear `Connected` when it ends.
 *
 * A staff EXERCISE SWITCH does not keep this connection alive across the switch: the console
 * reloads the page (`features/staff/hooks/useSetActiveExercise`), so boot re-resolves the scope
 * from the server and builds every store and this connection fresh. While the switch request is
 * in flight `beginExerciseSwitch()` stops the hub and makes `start()` REJECT quietly
 * (`SWITCHING`), so a consumer that re-attaches on `'stopped'` cannot reopen it on the old
 * principal AND does not believe it is live (it stays degraded or polling). A REFUSED switch
 * (`endExerciseSwitch()`) lifts the guard and announces `Disconnected('stopped')`, so every
 * consumer re-attaches through its own path (and falls back to polling if the hub is down); the
 * session reset lifts the guard too, so a sign-out mid-switch cannot strand the next identity.
 *
 * TESTABILITY. `createRealtimeConnection({ hubUrl, buildConnection })` lets a
 * test point the connection at a fake transport (or override the hub URL)
 * without a real WebSocket; the app uses the lazy shared `realtimeConnection`
 * singleton.
 *
 * World: participant-adjacent shared infrastructure — no UI, no COBRA.
 */

import { HubConnectionBuilder, HubConnectionState, LogLevel } from '@microsoft/signalr'
import type { HubConnection, IRetryPolicy } from '@microsoft/signalr'
import { getAccessToken, isPageIdentityCurrent } from '@/core/auth/tokenStore'
import { registerSessionReset } from '@/core/auth/sessionReset'
import type { HotModule } from '@/core/auth/sessionReset'
import { SITE_QUERY_PARAM, currentSiteAddress } from '@/core/services/siteAddress'

export { HubConnectionState } from '@microsoft/signalr'

/** A handler for a hub event's payload. The payload is untyped at the transport
 * layer — each consumer validates/narrows it to its own contract. */
export type RealtimeEventHandler = (payload: unknown) => void

/**
 * Why a state transition happened, when the transport knows. Only one reason exists:
 * `'stopped'` accompanies the `Disconnected` that `stop()` causes (a DELIBERATE end,
 * e.g. the session's identity changed), as opposed to a bare `Disconnected`, which means
 * the connection was lost and auto-reconnect is exhausted. A consumer that polls as a
 * fallback should degrade on the latter and re-attach on the former.
 */
export type RealtimeStateReason = 'stopped'

/** Observes connection-state transitions; `reason` is set only for a deliberate stop. */
export type RealtimeStateListener = (
  state: HubConnectionState,
  reason?: RealtimeStateReason,
) => void

/**
 * The shared real-time transport surface consumers depend on. Kept minimal so
 * it is trivially faked in tests and cannot leak SignalR specifics to callers.
 */
export interface RealtimeConnection {
  /**
   * Registers `handler` for a hub event. Returns an idempotent unsubscribe.
   * Adding a handler never opens a new connection — it attaches to the shared one.
   *
   * `passive`: hears the event whenever a connection is up, but is no reason to have one: it is
   * not counted as "somebody is subscribed" when this module decides whether to keep trying, or to
   * start again after a refused exercise switch. For a handler that lives as long as the page,
   * whatever is on screen.
   */
  subscribe(
    eventName: string,
    handler: RealtimeEventHandler,
    options?: { readonly passive?: boolean },
  ): () => void

  /**
   * Observes connection-state transitions (Connected / Reconnecting / Disconnected).
   * A `Disconnected` caused by {@link RealtimeConnection.stop} carries the reason
   * `'stopped'`. Returns an unsubscribe.
   */
  onStateChange(listener: RealtimeStateListener): () => void

  /**
   * Starts the connection if it is not already started. Idempotent; resolves once
   * connected, rejects if the start fails (or if `stop()` overtakes it). After a
   * `stop()` this opens a NEW connection on the then-current session token with
   * every `subscribe`d handler re-attached.
   */
  start(): Promise<void>

  /**
   * Deliberately ends the connection (the session's identity is changing). Idempotent,
   * never throws or rejects, and safe in every state: never started, connecting (the
   * start in flight is rejected and its half-made connection closed), connected or
   * reconnecting. `subscribe`d handlers survive and are re-attached by the next
   * `start()`. Resolves once the abandoned connection has finished closing; callers
   * that do not care (the session reset) may ignore the promise, and `start()` never
   * waits on it.
   */
  stop(): Promise<void>

  /** The current connection state (`Disconnected` before the first start). */
  readonly state: HubConnectionState

  /**
   * True from the moment a live connection drops until it is back or deliberately stopped. For a
   * consumer that mounts in between, since `onStateChange` does not replay what it missed. False
   * for a connection that was never up. Absent (a test double) reads as false.
   */
  readonly lost?: boolean
}

/**
 * The app's shared connection: {@link RealtimeConnection} plus the one-way guard the staff
 * exercise switch uses. Kept off the base interface so a consumer's test double need not fake it.
 */
export interface ManagedRealtimeConnection extends RealtimeConnection {
  /**
   * An exercise switch is starting (#856): stops the connection and makes `start()` REJECT quietly
   * with {@link SWITCHING} (it builds nothing) until
   * {@link ManagedRealtimeConnection.endExerciseSwitch}, so a consumer that re-attaches on
   * `'stopped'` (the feed, a channel stream) cannot reopen the hub on the old principal while the
   * switch request is in flight, and does not mistake a refused start for a live connection.
   * One-way by design: a successful (or ambiguous) switch reloads the page, which discards this
   * state; only a REFUSED switch (or the session reset) ends it. Never rejects.
   */
  beginExerciseSwitch(): Promise<void>

  /**
   * The switch was refused (or the session ended): `start()` works again, and - if a switch was
   * in progress - `Disconnected` is announced with reason `'stopped'` (asynchronously, like
   * `stop()`'s, so a sign-out has cleared its tokens first), so every consumer re-attaches
   * through its own path - and, when something is subscribed and a session token exists, starts
   * the connection itself (consumers that only start once at attach would otherwise be left
   * without a hub). The consumers' own starts share that one start.
   */
  endExerciseSwitch(): void
}

/** Why `start()` refused while an exercise switch is in flight. */
export const SWITCHING = 'The realtime connection is stopped while the exercise is being switched.'

/**
 * How long a rebuilt connection must stay `Connected` before the terminal-close rebuild budget
 * is refilled. A hub that accepts and then drops us inside this window gets no second rebuild.
 */
export const STABLE_CONNECTION_MS = 30_000

/** Options for {@link createRealtimeConnection} — overrides used by tests. */
export interface CreateRealtimeConnectionOptions {
  /** Overrides the derived hub URL (used by tests to point at a fake transport). */
  readonly hubUrl?: string
  /** Overrides the `HubConnection` factory (used by tests to inject a fake). */
  readonly buildConnection?: (hubUrl: string) => HubConnection
}

const HUB_PATH = '/hubs/exercise'

/**
 * Derives the hub URL from the app origin. When `VITE_API_URL` is an absolute
 * origin (a split-host deploy) the hub shares that origin; a relative base
 * (e.g. `/api` behind a dev proxy) or an unset base falls through to the
 * current window origin.
 *
 * When the build enables it, the URL also names the site this page was opened at
 * (`?pulse_site=`, #322). It is in the URL because a browser cannot set a header on a
 * WebSocket upgrade; SignalR keeps the query on negotiate, on every transport and on
 * every reconnect.
 */
export function resolveHubUrl(): string {
  const hubUrl = resolveBareHubUrl()
  const site = currentSiteAddress()
  return site === null ? hubUrl : `${hubUrl}?${SITE_QUERY_PARAM}=${encodeURIComponent(site)}`
}

function resolveBareHubUrl(): string {
  const apiBase = import.meta.env.VITE_API_URL
  if (typeof apiBase === 'string' && apiBase.length > 0) {
    try {
      return new URL(HUB_PATH, apiBase).toString()
    } catch {
      // Relative base (e.g. '/api' for a dev proxy) — fall through to the app origin.
    }
  }
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  return `${origin}${HUB_PATH}`
}

/**
 * Supplies the session token SignalR presents on every negotiate and on every
 * reconnect attempt (feature: identity-auth-roles, story 11).
 *
 * Reads `tokenStore` PER CALL, never a value captured once, so a token rotated
 * by the shared axios client's silent refresh (`core/services/api.ts`) is
 * picked up on the next (re)connect without rebuilding the connection.
 *
 * Returns `''` when nothing is stored — the documented "no credential" signal.
 * The connection then fails closed against the server's default-deny gate (401)
 * rather than silently attaching an empty credential the server might treat as
 * present.
 */
export function sessionAccessTokenFactory(): string {
  return getAccessToken() ?? ''
}

/** How long one connection keeps trying before it closes, and this module takes over. */
const RETRY_FOR_MS = 60_000

/** About 5 seconds. Random, so that a room full of people does not reconnect in step. */
const steadyRetryDelayMs = () => 5_000 * (0.8 + Math.random() * 0.4)

/**
 * Tries at once, after about 2 seconds, then about every 5. SignalR's own schedule ends with a
 * 30-second wait, so a short network drop left people without live posts long after the network
 * was back. The random part keeps a room full of people from reconnecting in step after a restart.
 */
export const RECONNECT_POLICY: IRetryPolicy = {
  nextRetryDelayInMilliseconds({ previousRetryCount, elapsedMilliseconds }) {
    if (elapsedMilliseconds >= RETRY_FOR_MS) return null
    if (previousRetryCount === 0) return Math.random() * 500
    const delay = steadyRetryDelayMs()
    return previousRetryCount === 1 ? delay * 0.4 : delay
  },
}

/**
 * The default live `HubConnection`: authenticated, auto-reconnecting,
 * warning-level logging.
 *
 * CREDENTIALS (feature: identity-auth-roles, story 11; COR-012). The hub used
 * to connect with no credential at all, and the server used to accept that —
 * an unauthenticated client could negotiate, join the exercise group, and
 * receive live `PostReceived` frames (#359). Both hub endpoints now sit behind
 * the API's default-deny session gate, so the connection MUST present the
 * session token.
 *
 * The token comes from {@link sessionAccessTokenFactory}, which reads the same
 * dependency-free `tokenStore` leaf the axios client does — so this module
 * gains no coupling to React context or `sessionResolver`.
 *
 * The client sends the token as an `Authorization` header where it can
 * (negotiate, long polling) and as `?access_token=` where a browser cannot set
 * headers (WebSocket upgrade, SSE); the server accepts the query form under
 * `/hubs` only.
 */
function createDefaultHubConnection(hubUrl: string): HubConnection {
  return new HubConnectionBuilder()
    .withUrl(hubUrl, { accessTokenFactory: sessionAccessTokenFactory })
    .withAutomaticReconnect(RECONNECT_POLICY)
    .configureLogging(LogLevel.Warning)
    .build()
}

/** One registered `subscribe`, kept so a rebuilt `HubConnection` can be given it back. */
interface Subscription {
  readonly eventName: string
  readonly handler: RealtimeEventHandler
  readonly passive: boolean
}

/** Why a start that `stop()` overtook was rejected (the real SignalR reports its own abort). */
const STOPPED_DURING_START = 'The realtime connection was stopped while it was starting.'

/**
 * Closes an abandoned `HubConnection` as far as it will go, and NEVER rejects.
 *
 * `HubConnection.stop()` is asked synchronously (this runs up to its first `await` as soon
 * as it is called), so the transport starts closing at once. If a `start()` was in flight
 * we then let it settle and, should it have produced a live connection anyway (a transport
 * that finished its handshake despite the abort), stop that too: a stop must never leave a
 * connection that was negotiated on the old identity's token.
 */
async function closeQuietly(
  connection: HubConnection,
  startInFlight: Promise<void> | null,
): Promise<void> {
  try {
    await connection.stop()
  } catch {
    // Closing is best effort; there is nothing a caller could do about a failed close.
  }
  if (startInFlight !== null) {
    try {
      await startInFlight
    } catch {
      // The rejection belongs to whoever called start(); here we only wait for it to settle.
    }
  }
  if (connection.state !== HubConnectionState.Disconnected) {
    try {
      await connection.stop()
    } catch {
      // As above.
    }
  }
}

/** A session is stored, and it is this page's own: another tab may have replaced it (COR-001). */
function isSignedIn(): boolean {
  return getAccessToken() !== null && isPageIdentityCurrent()
}

/**
 * The single shared connection. The underlying `HubConnection` is built lazily
 * on the first `subscribe`/`start` — importing this module (or the singleton
 * below) touches neither the network nor `window`. After `stop()` it is built
 * afresh on the next `subscribe`/`start` (see the module header).
 */
class SharedRealtimeConnection implements ManagedRealtimeConnection {
  private readonly buildConnection: (hubUrl: string) => HubConnection
  private readonly hubUrlOverride: string | undefined
  private readonly stateListeners = new Set<RealtimeStateListener>()
  /** Every live `subscribe`, so the handlers outlive any one `HubConnection` (see `stop`). */
  private readonly subscriptions = new Set<Subscription>()
  private connection: HubConnection | null = null
  private startPromise: Promise<void> | null = null
  /**
   * Settles when the connection the MOST RECENT `stop()` abandoned has finished closing. Not a
   * chain of every earlier close: one hung negotiate must not make every later stop() hang.
   */
  private closing: Promise<void> = Promise.resolve()
  /** True once a terminal close has been answered with a rebuild; refilled by a good connect. */
  private rebuildSpent = false
  /** True between `beginExerciseSwitch()` and `endExerciseSwitch()`: `start()` is a no-op. */
  private exerciseSwitching = false
  /** Counts `stop()` calls, so a terminal-close handler can tell a stop happened meanwhile. */
  private stopCount = 0
  /**
   * True while the current connection is a DEAD one left in place: after a terminal close whose
   * rebuild budget was spent, or after a start that failed. A `stop()` must still drop it and
   * announce `'stopped'`: the connection reads Disconnected, but consumers are waiting for a
   * deliberate end before they re-attach for the next identity.
   */
  private deadAfterClose = false
  /** Refills the rebuild budget once the connection has stayed up for STABLE_CONNECTION_MS. */
  private stableTimer: ReturnType<typeof setTimeout> | null = null
  private isLost = false
  /** Pending while the connection is down and will be tried again (see the module header). */
  private retryTimer: ReturnType<typeof setTimeout> | null = null

  constructor(options: CreateRealtimeConnectionOptions = {}) {
    this.buildConnection = options.buildConnection ?? createDefaultHubConnection
    this.hubUrlOverride = options.hubUrl
  }

  get state(): HubConnectionState {
    return this.connection?.state ?? HubConnectionState.Disconnected
  }

  get lost(): boolean {
    return this.isLost
  }

  subscribe(
    eventName: string,
    handler: RealtimeEventHandler,
    { passive = false }: { readonly passive?: boolean } = {},
  ): () => void {
    if (!passive) this.ensureConnection()
    const subscription: Subscription = { eventName, handler, passive }
    this.subscriptions.add(subscription)
    // None yet (passive): `ensureConnection` attaches it when one is built.
    this.connection?.on(eventName, handler)
    return () => {
      if (!this.subscriptions.delete(subscription)) return
      // The CURRENT connection: it may have been rebuilt since this subscribe.
      this.connection?.off(eventName, handler)
    }
  }

  onStateChange(listener: RealtimeStateListener): () => void {
    this.stateListeners.add(listener)
    return () => {
      this.stateListeners.delete(listener)
    }
  }

  start(): Promise<void> {
    // An exercise switch is in flight: the page is about to reload. Refuse quietly (see
    // beginExerciseSwitch): a consumer re-attach cannot reopen the hub on the old principal, and
    // a rejection (not a resolve) keeps the consumer degraded instead of believing it is live.
    if (this.exerciseSwitching) return Promise.reject(new Error(SWITCHING))
    const connection = this.ensureConnection()
    if (connection.state === HubConnectionState.Connected) return Promise.resolve()
    if (this.startPromise !== null) return this.startPromise
    this.cancelRetry()

    const pending: Promise<void> = connection
      .start()
      .then(() => {
        if (this.connection !== connection) {
          // stop() overtook this start and is closing this connection (and re-stopping it if
          // it came up after all): do not announce a connection that is already abandoned.
          throw new Error(STOPPED_DURING_START)
        }
        this.deadAfterClose = false
        this.armStableTimer()
        this.emitState(HubConnectionState.Connected)
      })
      .catch((error: unknown) => {
        // Failed to connect: clear the memo so a later start() (the polling
        // recovery driver) can retry rather than replaying this rejection. Only if it is
        // still OURS: after a stop() a newer start may own the memo.
        if (this.startPromise === pending) this.startPromise = null
        if (this.connection === connection) {
          this.deadAfterClose = true
          this.scheduleRetry()
        }
        throw error
      })
    this.startPromise = pending
    return pending
  }

  beginExerciseSwitch(): Promise<void> {
    this.exerciseSwitching = true
    return this.stop()
  }

  endExerciseSwitch(): void {
    if (!this.exerciseSwitching) return
    this.exerciseSwitching = false
    // Announced AFTER the rest of a synchronous reset pass (and, on sign-out, after the token
    // clear that follows it), like stop()'s: consumers re-attach for the world as it will be.
    void Promise.resolve().then(() => {
      this.emitState(HubConnectionState.Disconnected, 'stopped')
      // Not every consumer re-attaches on a deliberate stop: some (the review queue, noise,
      // overlay, clock sync) call start() once at attach and then only listen for `Connected`,
      // and the first two have no polling fallback. So restart here too, when someone is
      // subscribed and a session token exists. Consumer start()s made by the announcement above
      // share this memoised start, so exactly one connection is built; a failure is retried
      // like any other.
      if (this.isWanted() && getAccessToken() !== null) {
        this.start().catch(() => {})
      }
    })
  }

  stop(): Promise<void> {
    this.stopCount += 1
    // A new identity (sign-out, then sign-in) gets its own terminal-close rebuild.
    this.rebuildSpent = false
    const connection = this.connection
    if (connection === null) return this.closing

    const startInFlight = this.startPromise
    const wasLive =
      connection.state !== HubConnectionState.Disconnected ||
      startInFlight !== null ||
      this.deadAfterClose
    this.cancelRetry()
    // Nothing up, nothing coming up and nothing dead to bury (never started, or already
    // closed): there is nothing to end, and the built-but-idle connection can serve the next
    // start() as it is.
    if (!wasLive) return this.closing
    this.deadAfterClose = false

    // Abandon the connection SYNCHRONOUSLY, before anything awaits: from here `state` reads
    // Disconnected and a start() builds a new connection rather than touching this one.
    this.connection = null
    this.startPromise = null
    this.clearStableTimer()
    try {
      // Detach every handler first, so a frame still in flight from the old identity's
      // exercise reaches nobody - least of all a consumer already subscribed for the next one.
      for (const { eventName, handler } of this.subscriptions) connection.off(eventName, handler)
    } catch {
      // Detaching is best effort; the connection is abandoned either way.
    }

    this.closing = closeQuietly(connection, startInFlight)
    // Announced AFTER the rest of the synchronous reset pass (and, on sign-out, after the
    // token clear that follows it) so a listener that re-attaches sees the world as it
    // will be, not as it was.
    void Promise.resolve().then(() => {
      this.emitState(HubConnectionState.Disconnected, 'stopped')
    })
    return this.closing
  }

  /** Tries again shortly, or as soon as the network or the tab comes back. */
  private scheduleRetry(): void {
    if (this.retryTimer !== null || !this.mayRetry()) return
    this.retryTimer = setTimeout(this.retryNow, steadyRetryDelayMs())
    window.addEventListener('online', this.retryNow)
    document.addEventListener('visibilitychange', this.retryWhenVisible)
  }

  private cancelRetry(): void {
    if (this.retryTimer === null) return
    clearTimeout(this.retryTimer)
    this.retryTimer = null
    window.removeEventListener('online', this.retryNow)
    document.removeEventListener('visibilitychange', this.retryWhenVisible)
  }

  /** Signed out, replaced by another tab's sign-in, or nobody listening: do not try. */
  private mayRetry(): boolean {
    return isSignedIn() && this.isWanted()
  }

  /** Somebody is subscribed who needs a connection to be up. */
  private isWanted(): boolean {
    return [...this.subscriptions].some(({ passive }) => !passive)
  }

  private readonly retryNow = (): void => {
    this.cancelRetry()
    if (this.mayRetry()) this.start().catch(() => {}) // a failure has scheduled the next try
  }

  private readonly retryWhenVisible = (): void => {
    if (document.visibilityState === 'visible') this.retryNow()
  }

  private armStableTimer(): void {
    this.clearStableTimer()
    this.stableTimer = setTimeout(() => {
      this.stableTimer = null
      this.rebuildSpent = false
    }, STABLE_CONNECTION_MS)
  }

  private clearStableTimer(): void {
    if (this.stableTimer !== null) clearTimeout(this.stableTimer)
    this.stableTimer = null
  }

  /**
   * A terminal close (auto-reconnect exhausted) with a session still signed in: abandon the dead
   * connection and start ONE fresh one on the current token (the old one may have been refused
   * because its principal changed - #856). The dead connection is dropped, `startPromise`
   * included, BEFORE listeners hear `Disconnected`, so a listener that calls `start()` straight
   * away builds a fresh connection instead of reviving the dead one - and then owns the restart.
   */
  private handleTerminalClose(closed: HubConnection): void {
    this.clearStableTimer()
    this.startPromise = null
    const stopsBefore = this.stopCount
    const rebuild = !this.rebuildSpent && isSignedIn()
    if (rebuild) {
      this.rebuildSpent = true
      this.connection = null
      try {
        for (const { eventName, handler } of this.subscriptions) closed.off(eventName, handler)
      } catch {
        // Best effort; the connection is dead.
      }
    } else {
      // Left in place, dead: a later stop() must still bury it and announce 'stopped'.
      this.deadAfterClose = true
    }
    this.emitState(HubConnectionState.Disconnected)
    if (!rebuild) {
      // Paced, unlike the rebuild. Not if a listener stopped the connection or started it again.
      if (this.connection === closed && this.startPromise === null) this.scheduleRetry()
      return
    }
    // A listener (or a stop()) already moved on: the restart is theirs. Re-checked AFTER the
    // emit: a listener may have stopped the connection or signed the session out meanwhile.
    if (this.connection !== null) return
    if (this.stopCount !== stopsBefore || !isSignedIn()) return
    const attempt = this.start()
    const rebuilt = this.connection
    attempt.catch(() => {
      // Failed. Announce the loss only if the connection WE started is still the current one:
      // a stop() that overtook it owns the story now. The budget stays spent.
      if (this.connection !== rebuilt) return
      this.deadAfterClose = true
      this.emitState(HubConnectionState.Disconnected)
    })
  }

  private ensureConnection(): HubConnection {
    if (this.connection !== null) return this.connection

    const hubUrl = this.hubUrlOverride ?? resolveHubUrl()
    const connection = this.buildConnection(hubUrl)
    // Every callback below ignores a connection stop() has abandoned: it is closing in the
    // background and must not speak for the shared connection any more.
    connection.onreconnecting(() => {
      if (this.connection !== connection) return
      this.clearStableTimer()
      this.emitState(HubConnectionState.Reconnecting)
    })
    connection.onreconnected(() => {
      if (this.connection !== connection) return
      this.deadAfterClose = false
      this.armStableTimer()
      this.emitState(HubConnectionState.Connected)
    })
    connection.onclose(() => {
      if (this.connection !== connection) return
      // SignalR has given up: see handleTerminalClose.
      this.handleTerminalClose(connection)
    })
    for (const { eventName, handler } of this.subscriptions) connection.on(eventName, handler)
    this.connection = connection
    return connection
  }

  private emitState(state: HubConnectionState, reason?: RealtimeStateReason): void {
    this.isLost = state !== HubConnectionState.Connected && reason !== 'stopped'
    for (const listener of [...this.stateListeners]) {
      try {
        listener(state, reason)
      } catch {
        // One listener's failure must not starve the others - or reject start()/stop().
      }
    }
  }
}

/**
 * Creates an isolated realtime connection. The app uses {@link realtimeConnection};
 * tests use this to inject a fake.
 */
export function createRealtimeConnection(
  options: CreateRealtimeConnectionOptions = {},
): ManagedRealtimeConnection {
  return new SharedRealtimeConnection(options)
}

/**
 * The app-wide shared connection. Every consumer subscribes here — nothing else
 * should construct a `HubConnection`. Lazy: no side effects until first use.
 */
export const realtimeConnection: ManagedRealtimeConnection = createRealtimeConnection()

// The shared connection belongs to ONE identity (see the module header), so every end of a
// session - sign-out and every sign-in, both through `resetClientSession()` - stops it. Done
// through the registry, not a direct import, so `core/auth` stays free of `core/realtime`.
// `stop()` never rejects, so ignoring the promise is safe.
/**
 * What the session reset does to the shared connection: lift a switch guard (a sign-out in the
 * middle of a switch must not strand the next identity's hub), then stop. Exported so a test can
 * drive it against a fake transport.
 */
export function resetConnectionForSession(connection: ManagedRealtimeConnection): void {
  connection.endExerciseSwitch()
  void connection.stop()
}

registerSessionReset(() => {
  resetConnectionForSession(realtimeConnection)
}, import.meta.hot)

/**
 * Stops `connection` when Vite hot-replaces the module that calls this (dev only; `hot` is
 * `undefined` in a production build). A hot-replaced `connection.ts` creates a NEW singleton, so
 * without this the old one would stay connected - on its identity's groups - with nobody holding
 * it. Takes the connection and `hot` as arguments so a test can drive the dispose callback.
 */
export function stopOnHotDispose(connection: RealtimeConnection, hot?: HotModule): void {
  hot?.dispose(() => {
    void connection.stop()
  })
}

stopOnHotDispose(realtimeConnection, import.meta.hot)

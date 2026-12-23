/**
 * features/channels/data/readConfirmation.ts
 * ---------------------------------------------------------------------------
 * FAIL-CLOSED CONFIRMATION shared by `useContentItem` and `useContentList` (the Critical
 * retraction rule: once an article is retracted, its headline and body are never shown to the
 * reader by any path). Participant world; no UI.
 *
 * THE PROBLEM. Frames only reach MOUNTED hooks. A retraction heard by no mounted hook (the reader
 * was on another page, in another channel, or the stream had a gap) never reaches the React Query
 * cache, so a cached copy may be of a retracted story. A hook that renders its cache at once
 * would show that headline until the revalidation lands, or for ever if it never does.
 *
 * THE RULE. A hook has a BASELINE: a mount, a key change, or a recreated query. The cache is not
 * exposed until a server READ THAT STARTED AFTER THE BASELINE has SUCCEEDED ("confirmed").
 * Before that: the hook's loading state, or its error state if that read failed. Once confirmed
 * the rows stay on screen through background refetches, stream merges, load-more and bursts
 * (NFR-002: a mounted, confirmed hook never drops back to loading).
 *
 * WHY "A READ", NOT "THE CACHE WAS WRITTEN". `dataUpdateCount` / `dataUpdatedAt` advance on ANY
 * `setQueryData`, and the stream merge (`streamMerge.ts` through `cacheWrite.ts` `applyToCache`)
 * writes list caches with `setQueryData`. A frame merged before the confirming read lands would
 * otherwise "confirm" stale rows. So confirmation is tracked by a LEDGER instead:
 *   1. the hook's `queryFn` calls `stampRead(...)`: the first call of every fetch (identified by
 *      its AbortSignal, which React Query makes once per fetch) takes a ticket from one global
 *      counter and records whether it is a FULL read (an item read, or a list read from its first
 *      page; a "Load more" is not: it refetches nothing already cached);
 *   2. one QueryCache listener per client sees the query's actions. React Query marks
 *      `setQueryData` writes `manual: true`; a real fetch result is not. Every `fetch` action
 *      (a fetch starting) takes a ticket into `ledger.started` and CLEARS `ledger.current`, and
 *      a `queryFn` call sets it, so `current` is
 *      the record of the fetch that is running only if that fetch really called the `queryFn`.
 *      A non-manual `success` credits `current` when it is a FULL read. A success that did not
 *      call the `queryFn` credits NOTHING: an infinite query's "load more" with no next page
 *      returns the old data without calling it yet dispatches a success, and it also cancels any
 *      running read, so it must not inherit the cancelled read's ticket. As a second guard a
 *      success whose `fetchMeta.fetchMore` is set (a load-more; `fetchMeta` is set by the
 *      `fetch` action and kept at `success`, and a refetch after a load-more resets it) never
 *      credits;
 *   3. a baseline records the global counter when it is created (in render). It is confirmed when
 *      the ledger's credited ticket is GREATER: the credited read began after the baseline.
 * A read already in flight at the baseline (a previous mount's refetch that another observer
 * kept alive) holds a ticket from before it, so it never confirms; the effect below cancels it
 * and starts a read of this baseline's own. A cancelled read cannot succeed (React Query ignores
 * a cancelled retryer's late result even when the request ignores the abort signal), a retried
 * read keeps its fetch's ticket, and a failed read credits nothing (so the error state shows).
 * The ledger is keyed on the Query OBJECT: a removed and recreated query starts from nothing,
 * and the baseline (which also holds the query object) resets with it. StrictMode: the baseline
 * is state initialised in render and idempotent; the effect only STARTS a read when none of this
 * baseline's own is in flight (a mount's observer fetch has already started by then and is joined,
 * never doubled), and `refetchOnMount: 'always'` is unchanged.
 *
 * SELF-HEALING. The ensure-a-read check runs for a new baseline AND (in a microtask, after the
 * cache action that caused it has finished) on every action on this query while the baseline is
 * unconfirmed: if anything cancelled the confirming read (a `cancelQueries`, another observer's
 * load-more), the query is idle and no read of this baseline is in flight, so one is started.
 * It cannot loop: a FAILED read leaves the query in `status: 'error'`, which is never retried
 * (the error state shows; the page's retry starts the next read); a cancelled read reverts to its
 * earlier state, so it is re-read. A read that is in flight OR PAUSED (offline) and began after
 * the baseline counts as "in flight"; a pre-baseline one, paused or not, is replaced;
 * another observer's running load-more is waited out, not cancelled (its settle re-runs the
 * check). Each
 * re-read is started only when nothing of this baseline's own is running, so it also cannot
 * double an ordinary mount's read. Once confirmed the check is a no-op.
 *
 * Confirmation is read through `useSyncExternalStore` on the ledger, so a settle re-renders the
 * hook even when the data is structurally identical.
 *
 * RECHECK (a stream gap under a MOUNTED hook). Frames sent while the hub was down are lost, so a
 * confirmed cache may hold a story retracted during the gap. The hook calls `recheck()` on
 * resync and starts a read. Only a FAILURE withholds: while that read is in flight the rows stay,
 * as they did through the disconnected window itself (NFR-002: no drop to loading on every
 * reconnect). If a full read that began after the recheck FAILS, `recheckWithheld` hides the
 * cache until a full read that began after the recheck SUCCEEDS, so stale rows do not flash back
 * during a retry. `recheckFailed` says that failure is current (no newer read running): show the
 * error state; otherwise loading. A read already running at the recheck can neither satisfy it
 * nor, on its own, withhold. Failures are remembered in the sticky `lastFailedTicket`
 * (`failedTicket` is cleared by the next fetch start). A second gap before the first recheck is
 * satisfied moves the ticket a read must beat, but keeps counting failures from the FIRST one:
 * a reconnect never un-withholds. A new baseline drops any recheck.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CancelledError, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query'

interface FetchRecord {
  readonly ticket: number
  readonly full: boolean
}

interface Ledger {
  /** The running fetch, only if it has called its `queryFn` (cleared when a fetch starts). */
  current: FetchRecord | null
  /**
   * The latest fetch START seen (the `fetch` action), whether or not it has reached its `queryFn`
   * (an OFFLINE fetch is paused before calling it). Only for "is a read of mine running".
   */
  started: { readonly ticket: number; readonly loadMore: boolean } | null
  /** The newest FULL read ticket that succeeded (0: none). */
  confirmedTicket: number
  /**
   * The ticket of the latest FULL read that FAILED (0: none, or a newer read has started since).
   * Ownership of an error: `status: 'error'` is kept by React Query while a later read runs, so
   * the query's own flag cannot tell this baseline's failure from an earlier one.
   */
  failedTicket: number
  /** The newest FULL read ticket that ever failed (0: none). Never cleared (see RECHECK). */
  lastFailedTicket: number
  readonly listeners: Set<() => void>
}

let lastTicket = 0
const ledgers = new WeakMap<object, Ledger>()
const fetchRecords = new WeakMap<AbortSignal, FetchRecord>()
const listening = new WeakSet<QueryClient>()

function ledgerOf(query: object): Ledger {
  let ledger = ledgers.get(query)
  if (ledger === undefined) {
    ledger = {
      current: null,
      started: null,
      confirmedTicket: 0,
      failedTicket: 0,
      lastFailedTicket: 0,
      listeners: new Set(),
    }
    ledgers.set(query, ledger)
  }
  return ledger
}

function findQuery(queryClient: QueryClient, queryKey: QueryKey): Query | undefined {
  return queryClient.getQueryCache().find({ queryKey, exact: true })
}

function notifyAll(ledger: Ledger): void {
  for (const listener of [...ledger.listeners]) listener()
}

/** One cache listener per client: tracks the running fetch and credits a FULL read's ticket. */
function ensureListening(queryClient: QueryClient): void {
  if (listening.has(queryClient)) return
  listening.add(queryClient)
  queryClient.getQueryCache().subscribe(event => {
    if (event.type !== 'updated') return
    if (event.action.type === 'fetch') {
      // A fetch is starting: until it calls the `queryFn`, no record belongs to it.
      lastTicket += 1
      const ledger = ledgerOf(event.query)
      ledger.current = null
      if (ledger.failedTicket !== 0) {
        ledger.failedTicket = 0
        notifyAll(ledger)
      }
      ledger.started = {
        ticket: lastTicket,
        loadMore: event.action.meta?.fetchMore !== undefined,
      }
      return
    }
    if (event.action.type === 'error') {
      // A cancelled read is not a failure. A failed FULL read that reached its queryFn is.
      const failing = ledgers.get(event.query)
      const running = failing?.current
      if (
        failing !== undefined && running !== null && running !== undefined && running.full
        && !(event.action.error instanceof CancelledError)
      ) {
        failing.failedTicket = running.ticket
        failing.lastFailedTicket = Math.max(failing.lastFailedTicket, running.ticket)
        notifyAll(failing)
      }
      return
    }
    if (event.action.type !== 'success' || event.action.manual) return
    const ledger = ledgers.get(event.query)
    const current = ledger?.current
    if (ledger === undefined || current === null || current === undefined || !current.full) return
    if (event.query.state.fetchMeta?.fetchMore !== undefined) return
    // Tickets only grow, so confirmation only moves forward: an older read that settles late
    // (after a newer one was credited) must not lower `confirmedTicket`. Tickets are taken at a
    // fetch's first queryFn call and a cancelled read cannot succeed, so a late OLDER success
    // cannot happen through React Query today; the guard is kept as a cheap invariant, and it
    // is covered by no test because no sequence reaches it.
    if (current.ticket <= ledger.confirmedTicket) return
    ledger.confirmedTicket = current.ticket
    ledger.failedTicket = 0
    notifyAll(ledger)
  })
}

/**
 * Called by the hook's `queryFn` on EVERY call. `isFullRead`: this call belongs to a fetch that
 * re-reads everything the cache holds (an item read; a list read from its first page).
 */
export function stampRead(
  queryClient: QueryClient,
  queryKey: QueryKey,
  signal: AbortSignal,
  isFullRead: boolean,
): void {
  ensureListening(queryClient)
  let record = fetchRecords.get(signal)
  if (record === undefined) {
    lastTicket += 1
    record = { ticket: lastTicket, full: isFullRead }
    fetchRecords.set(signal, record)
  }
  const query = findQuery(queryClient, queryKey)
  if (query !== undefined) {
    const ledger = ledgerOf(query)
    if (ledger.current !== record && ledger.failedTicket !== 0) {
      ledger.failedTicket = 0 // a new read started: an earlier failure is no longer the state
      notifyAll(ledger)
    }
    ledger.current = record
  }
}

interface Baseline {
  readonly key: string
  /** The query object the ledger belongs to: a removed and recreated query is a NEW baseline. */
  readonly query: Query | undefined
  /** The global ticket counter when this baseline began: a confirming read needs a greater one. */
  readonly ticket: number
}

/** An outstanding (or since satisfied) recheck of one baseline. */
interface Recheck {
  readonly baseline: Baseline
  /** The counter at the first still-unsatisfied recheck: a later failure withholds. */
  readonly from: number
  /** The counter at the latest recheck: only a read with a greater ticket satisfies it. */
  readonly ticket: number
}

export interface ReadConfirmationOptions<TData = unknown> {
  readonly queryClient: QueryClient
  readonly queryKey: QueryKey
  /**
   * Optional and IGNORED: the hook derives the key id itself (`JSON.stringify(queryKey)`; the
   * baseline resets when it changes). Kept so existing callers compile; in development a value
   * that differs from the derived one is reported, since two independent key inputs would let the
   * baseline and the query disagree.
   */
  readonly keyId?: string
  readonly enabled: boolean
  /**
   * Whether the cached `data` of an unconfirmed baseline needs a confirming read started on
   * purpose (the item hook leaves a cached tombstone / not-found alone). Default: always.
   * A stable function (it is an effect dependency).
   */
  readonly needsRead?: (cached: TData | undefined) => boolean
}

const always = (): boolean => true

export interface ReadConfirmation {
  /** A read that started after the baseline has succeeded: the cache may be shown. */
  readonly confirmed: boolean
  /**
   * A read that started after the baseline FAILED, and no newer read has started: the error
   * state is this baseline's. While unconfirmed and not `failed`, an `isError` query is showing an
   * EARLIER failure (React Query keeps `status: 'error'` through the next read): report loading.
   */
  readonly failed: boolean
  /** The server may be ahead of the cache (a stream gap): a read begun from now must verify it. */
  readonly recheck: () => void
  /** A read after an unsatisfied recheck has FAILED: do not expose the cache. */
  readonly recheckWithheld: boolean
  /** `recheckWithheld`, and no newer read is running: the error state. */
  readonly recheckFailed: boolean
}

/**
 * `true` once a read that started after this baseline has succeeded. Also guarantees every
 * baseline gets its own confirming read (see SELF-HEALING in the header): `refetchOnMount:
 * 'always'` covers a MOUNT only (a key change refetches just a STALE query), and a read in flight
 * from before the baseline cannot confirm, so when none of this baseline's own is in flight (or
 * paused) one is started, cancelling a stale one. On an ordinary mount the observer's own read is
 * already running and nothing extra is started.
 */
export function useReadConfirmation<TData = unknown>(
  options: ReadConfirmationOptions<TData>,
): ReadConfirmation {
  const { queryClient, queryKey, enabled, needsRead = always } = options
  const keyId = JSON.stringify(queryKey)
  if (import.meta.env.DEV && options.keyId !== undefined && options.keyId !== keyId) {
    console.error(`useReadConfirmation: keyId "${options.keyId}" does not match queryKey ${keyId}`)
  }
  // Held in a ref so an inline `needsRead` cannot churn the effect (it would re-run every render).
  const needsReadRef = useRef(needsRead)
  useEffect(() => {
    needsReadRef.current = needsRead
  })
  ensureListening(queryClient)

  // State set during render (the supported "adjust state on prop change" pattern), so
  // StrictMode's double render and effects read the same value.
  const read = (): Baseline => ({
    key: keyId,
    query: findQuery(queryClient, queryKey),
    ticket: lastTicket,
  })
  const [held, setHeld] = useState(read)
  let baseline = held
  if (held.key !== keyId || held.query !== findQuery(queryClient, queryKey)) {
    baseline = read()
    setHeld(baseline)
  }

  const baselineQuery = baseline.query
  const subscribe = useCallback((notify: () => void) => {
    if (baselineQuery === undefined) return () => undefined
    const { listeners } = ledgerOf(baselineQuery)
    listeners.add(notify)
    return () => {
      listeners.delete(notify)
    }
  }, [baselineQuery])
  const snapshot = useSyncExternalStore(subscribe, () => {
    if (baselineQuery === undefined) return '0:0:0'
    const ledger = ledgerOf(baselineQuery)
    return `${ledger.confirmedTicket}:${ledger.failedTicket}:${ledger.lastFailedTicket}`
  })
  const [confirmedTicket = 0, failedTicket = 0, lastFailedTicket = 0] =
    snapshot.split(':').map(Number)
  const confirmed = confirmedTicket > baseline.ticket
  // THIS baseline's own read failed (and none has started since).
  const failed = !confirmed && failedTicket > baseline.ticket

  const [heldRecheck, setRecheck] = useState<Recheck | null>(null)
  const recheck = useCallback(() => {
    // Read NOW, not in the updater: React may run that after the caller's read took its ticket.
    const ticket = lastTicket
    const newest = baseline.query === undefined ? 0 : ledgerOf(baseline.query).confirmedTicket
    setRecheck(previous => ({
      baseline,
      from: previous?.baseline === baseline && newest <= previous.ticket ? previous.from : ticket,
      ticket,
    }))
  }, [baseline])
  const pending = heldRecheck?.baseline === baseline ? heldRecheck : null
  const recheckWithheld = pending !== null
    && confirmedTicket <= pending.ticket
    && lastFailedTicket > pending.from
    && lastFailedTicket > confirmedTicket
  const recheckFailed = recheckWithheld && failedTicket > pending.from

  useEffect(() => {
    if (!enabled) return
    let disposed = false
    let scheduled = false

    /** Starts a read of this baseline's own when none is running. */
    const ensureRead = (): void => {
      const query = findQuery(queryClient, queryKey)
      if (query === undefined) return
      const ledger = ledgerOf(query)
      if (ledger.confirmedTicket > baseline.ticket) return
      const { state } = query
      if (!needsReadRef.current(state.data as TData | undefined)) return
      // THIS baseline's own failed read is the error state: not retried (no loop; the page's retry
      // starts the next read). An error that is not this baseline's (an earlier refetch's, which a
      // cancel-with-revert restores; a load-more's) is not an answer: read.
      // Applies to every check, the first included: an effect that re-runs after the failure (a
      // flipped `enabled`, any churn of its inputs) must not start the next read. A new baseline's
      // first read is never blocked: `failedTicket` is the ticket of a read that STARTED after
      // this baseline began (a fetch action clears it, a stamp replaces it), and a baseline made
      // after an old failure (a key change back to a failed key) has a greater ticket than it.
      if (state.status === 'error' && state.fetchStatus === 'idle'
        && ledger.failedTicket > baseline.ticket) return
      const running = state.fetchStatus !== 'idle' // fetching, or paused (offline)
      // A read of this baseline's own, running or paused: one that reached its `queryFn` and is
      // full, or one that has started but not reached it yet (a paused offline fetch).
      const own = ledger.current
      const ownRunning = own !== null
        ? own.full && own.ticket > baseline.ticket
        : ledger.started !== null && !ledger.started.loadMore
          && ledger.started.ticket > baseline.ticket
      if (running && ownRunning) return
      // Another observer's "load more" is running: it is not ours to cancel, and its settle is an
      // action on this query, so the check runs again then (and starts our read if still needed).
      const runningLoadMore = own !== null ? !own.full : ledger.started?.loadMore === true
      if (running && runningLoadMore) return
      void queryClient.refetchQueries({ queryKey, exact: true }, { cancelRefetch: running })
    }

    ensureRead()
    // Self-heal: re-check after any action on this query (a cancel of the confirming read, a
    // settle), in a microtask so the action that caused it, and a fetch it is part of, finish
    // first and a read started meanwhile is seen as running.
    const unsubscribe = queryClient.getQueryCache().subscribe(event => {
      if (event.type !== 'updated' || event.query !== findQuery(queryClient, queryKey)) return
      if (scheduled || ledgerOf(event.query).confirmedTicket > baseline.ticket) return
      scheduled = true
      queueMicrotask(() => {
        scheduled = false
        if (!disposed) ensureRead()
      })
    })
    return () => {
      disposed = true
      unsubscribe()
    }
    // `keyId` (the key's JSON) stands for `queryKey`: a caller that builds a fresh key array every
    // render must not re-run this effect (it would start a read per render, so a failed read would
    // loop). `baseline.key` is `keyId`, so a real key change still re-runs it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseline, enabled, queryClient, keyId])

  return { confirmed, failed, recheck, recheckWithheld, recheckFailed }
}

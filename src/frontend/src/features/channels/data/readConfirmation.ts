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
 *   2. one QueryCache listener per client sees the query's `success` action. React Query marks
 *      `setQueryData` writes `manual: true`; a real fetch result is not. A non-manual success
 *      credits the ticket of the fetch that ran (`ledger.current`) to the query's ledger when
 *      that fetch was FULL;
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
 * Confirmation is read through `useSyncExternalStore` on the ledger, so a settle re-renders the
 * hook even when the data is structurally identical.
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Query, QueryClient, QueryKey } from '@tanstack/react-query'

interface FetchRecord {
  readonly ticket: number
  readonly full: boolean
}

interface Ledger {
  /** The fetch that most recently called its `queryFn` (the one a `success` belongs to). */
  current: FetchRecord | null
  /** The newest FULL read ticket that succeeded (0: none). */
  confirmedTicket: number
  readonly listeners: Set<() => void>
}

let lastTicket = 0
const ledgers = new WeakMap<object, Ledger>()
const fetchRecords = new WeakMap<AbortSignal, FetchRecord>()
const listening = new WeakSet<QueryClient>()

function ledgerOf(query: object): Ledger {
  let ledger = ledgers.get(query)
  if (ledger === undefined) {
    ledger = { current: null, confirmedTicket: 0, listeners: new Set() }
    ledgers.set(query, ledger)
  }
  return ledger
}

function findQuery(queryClient: QueryClient, queryKey: QueryKey): Query | undefined {
  return queryClient.getQueryCache().find({ queryKey, exact: true })
}

/** One cache listener per client: credits a FULL read's ticket when its fetch succeeds. */
function ensureListening(queryClient: QueryClient): void {
  if (listening.has(queryClient)) return
  listening.add(queryClient)
  queryClient.getQueryCache().subscribe(event => {
    if (event.type !== 'updated' || event.action.type !== 'success' || event.action.manual) return
    const ledger = ledgers.get(event.query)
    const current = ledger?.current
    if (ledger === undefined || current === null || current === undefined || !current.full) return
    if (current.ticket <= ledger.confirmedTicket) return
    ledger.confirmedTicket = current.ticket
    for (const listener of [...ledger.listeners]) listener()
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
  if (query !== undefined) ledgerOf(query).current = record
}

interface Baseline {
  readonly key: string
  /** The query object the ledger belongs to: a removed and recreated query is a NEW baseline. */
  readonly query: Query | undefined
  /** The global ticket counter when this baseline began: a confirming read needs a greater one. */
  readonly ticket: number
}

export interface ReadConfirmationOptions {
  readonly queryClient: QueryClient
  readonly queryKey: QueryKey
  /** `JSON.stringify(queryKey)`: the baseline resets when it changes. */
  readonly keyId: string
  readonly enabled: boolean
  /**
   * Whether the cached `data` of an unconfirmed baseline needs a confirming read started on
   * purpose (the item hook leaves a cached tombstone / not-found alone). Default: always.
   * A stable function (it is an effect dependency).
   */
  readonly needsRead?: (cached: unknown) => boolean
}

const always = (): boolean => true

/**
 * `true` once a read that started after this baseline has succeeded. Also guarantees every
 * baseline gets its own confirming read: `refetchOnMount: 'always'` covers a MOUNT only (a key
 * change refetches just a STALE query), and a read in flight from before the baseline cannot
 * confirm, so when none of this baseline's own is in flight one is started (a stale in-flight
 * one is cancelled by it). Runs once per baseline, so it cannot loop; on an ordinary mount the
 * observer's own read is already running and nothing extra is started.
 */
export function useReadConfirmation(options: ReadConfirmationOptions): boolean {
  const { queryClient, queryKey, keyId, enabled, needsRead = always } = options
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

  const confirmedTicket = useSyncExternalStore(
    notify => {
      const query = baseline.query
      if (query === undefined) return () => undefined
      const { listeners } = ledgerOf(query)
      listeners.add(notify)
      return () => {
        listeners.delete(notify)
      }
    },
    () => (baseline.query === undefined ? 0 : ledgerOf(baseline.query).confirmedTicket),
  )
  const confirmed = confirmedTicket > baseline.ticket

  useEffect(() => {
    if (!enabled) return
    const query = findQuery(queryClient, queryKey)
    if (query === undefined) return
    const ledger = ledgerOf(query)
    if (ledger.confirmedTicket > baseline.ticket) return
    const { state } = query
    if (!needsRead(state.data)) return
    const fetching = state.fetchStatus === 'fetching'
    const own = ledger.current
    if (fetching && own !== null && own.full && own.ticket > baseline.ticket) return
    void queryClient.refetchQueries({ queryKey, exact: true }, { cancelRefetch: fetching })
  }, [baseline, enabled, needsRead, queryClient, queryKey])

  return confirmed
}

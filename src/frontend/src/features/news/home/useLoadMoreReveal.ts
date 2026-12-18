/**
 * features/news/home/useLoadMoreReveal.ts
 * ---------------------------------------------------------------------------
 * The bounded "Load more" list behind the home's Latest list (story 15) and the section pages
 * (story 16). Extracted from `OutletHome` unchanged so both pages share one implementation.
 *
 *  - Draws at most `pageSize` rows of `rows` at a time (bounded render, NFR-002).
 *  - `loadMore()` reveals the next page of rows already in hand; once they are all showing it
 *    asks the container for the next cursor (`onLoadMore`) and only grows when rows arrive.
 *  - Focus follows a Load more to the first newly revealed row (`listRef` scopes the search to
 *    `ul > li h3 a`), even when the button unmounts.
 *  - One fetch per click until `items` / `hasMore` / `loadingMore` change or the promise settles.
 *  - `resetKey` (the outlet slug, or outlet + section) starts a reused component at one page and
 *    drops an armed intent.
 *  - `cancelIntent()`: a live merge must not satisfy (and steal focus for) a Load more intent.
 *
 * `onLoadMore` must RETURN A PROMISE (settling releases the button) or toggle `loadingMore`.
 *
 * World: participant. No UI.
 */

import { useEffect, useRef, useState, type RefObject } from 'react'

export interface LoadMoreRevealArgs<T> {
  /** Every row the list could show, in display order. */
  readonly rows: readonly T[]
  /** The container's items (identity change releases the one-fetch guard). */
  readonly items: unknown
  readonly resetKey: string
  readonly pageSize: number
  readonly hasMore: boolean
  readonly loadingMore: boolean
  readonly onLoadMore?: () => void | Promise<unknown>
  /** The element holding the list (focus lands on its `ul > li h3 a`). */
  readonly listRef: RefObject<HTMLElement | null>
}

export interface LoadMoreReveal<T> {
  readonly shown: readonly T[]
  readonly canLoadMore: boolean
  readonly loadMore: () => void
  readonly cancelIntent: () => void
}

export function useLoadMoreReveal<T>({
  rows,
  items,
  resetKey,
  pageSize,
  hasMore,
  loadingMore,
  onLoadMore,
  listRef,
}: LoadMoreRevealArgs<T>): LoadMoreReveal<T> {
  const [visible, setVisible] = useState(pageSize)
  // A reused component (route change between outlets / sections) starts at one page.
  const [shownKey, setShownKey] = useState(resetKey)
  if (shownKey !== resetKey) {
    setShownKey(resetKey)
    setVisible(pageSize)
  }
  const shown = rows.slice(0, visible)
  const moreLocal = rows.length > visible
  const canLoadMore = moreLocal || hasMore

  // What the last Load more click is waiting for. `index` is the first row it should reveal;
  // `fetch` is true while a container fetch is still outstanding (`base` = rows length then).
  // It is cleared by: the key changing, a pending merge (a live reveal must not steal focus),
  // and a fetch that settles without growth.
  const intentRef = useRef<{ index: number, base: number, fetch: boolean } | null>(null)
  // One fetch per click until the items / cursor / loading flag change, or the promise settles.
  const fetchRequestedRef = useRef(false)
  const rowsLen = rows.length
  const rowsLenRef = useRef(rowsLen)
  useEffect(() => {
    rowsLenRef.current = rowsLen
  })

  useEffect(() => {
    // A different outlet / section: drop any armed intent and release the fetch guard.
    intentRef.current = null
    fetchRequestedRef.current = false
  }, [resetKey])

  useEffect(() => {
    fetchRequestedRef.current = false
  }, [items, hasMore, loadingMore])

  // The fetch this click asked for delivered rows: open room for them (and arm the focus).
  useEffect(() => {
    const intent = intentRef.current
    if (intent !== null && intent.fetch && rowsLen > intent.base) {
      intent.fetch = false
      setVisible(v => Math.max(v, intent.index + pageSize))
    }
  }, [rowsLen, pageSize])

  // A fetch that finished loading with no new rows leaves nothing to focus.
  const wasLoadingRef = useRef(loadingMore)
  useEffect(() => {
    const intent = intentRef.current
    if (wasLoadingRef.current && !loadingMore && intent !== null && intent.fetch
      && rowsLenRef.current <= intent.base) {
      intentRef.current = null
    }
    wasLoadingRef.current = loadingMore
  }, [loadingMore])

  const loadMore = () => {
    if (fetchRequestedRef.current) return
    const index = shown.length
    if (moreLocal) {
      // Rows already in hand: reveal the next page now and focus its first row.
      intentRef.current = { index, base: rowsLen, fetch: false }
      setVisible(v => v + pageSize)
      return
    }
    // Fetch-backed: `visible` only grows if rows actually arrive (see the effect above).
    const intent = { index, base: rowsLen, fetch: true }
    intentRef.current = intent
    fetchRequestedRef.current = true
    const result = onLoadMore?.()
    if (result instanceof Promise) {
      const settle = () => {
        fetchRequestedRef.current = false
        // Rows may land a render after the promise settles: judge "no growth" a tick later.
        setTimeout(() => {
          if (intentRef.current === intent && intent.fetch && rowsLenRef.current <= intent.base) {
            intentRef.current = null
          }
        }, 0)
      }
      result.then(settle, settle)
    }
  }

  const shownCount = shown.length
  useEffect(() => {
    const intent = intentRef.current
    if (intent === null || intent.fetch || shownCount <= intent.index) return
    intentRef.current = null
    // The Load more button may have unmounted while focused: land on the first new row instead.
    listRef.current?.querySelectorAll<HTMLElement>('ul > li h3 a')[intent.index]
      ?.focus({ preventScroll: false })
  }, [shownCount, listRef])

  const cancelIntent = () => {
    intentRef.current = null
  }

  return { shown, canLoadMore, loadMore, cancelIntent }
}

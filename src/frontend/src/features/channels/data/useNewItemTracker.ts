/**
 * features/channels/data/useNewItemTracker.ts
 * ---------------------------------------------------------------------------
 * The "N new stories" count and its polite live-region announcement for ONE
 * list, counting only what that list will show or refetch for (Gate 1: the
 * stream is channel-wide, so `useChannelStream`'s own count would include
 * stories this list never displays). `useContentList` decides what counts (it
 * knows its filters) and calls `noteNew` / `forget`; this hook owns the state.
 *
 * It mirrors `useChannelStream`'s live-region contract (NFR-001): distinct ids,
 * a retraction takes an item back out, the first arrival is announced at once
 * and later ones inside the window fold into ONE announcement
 * (`createAnnouncementCoalescer`, the same 5 s window), and a different list
 * (`resetKey`) starts clean. Participant world; no UI.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { createAnnouncementCoalescer, defaultNewItemsMessage } from './useChannelStream'

export interface NewItemTracker {
  /** Distinct new items since the last `clearNewItems()`. */
  readonly newItemCount: number
  readonly clearNewItems: () => void
  /** The latest coalesced announcement, for a consumer-rendered polite live region. */
  readonly announcement: string
  /** Increments with every announcement, so an identical message can be re-announced. */
  readonly announcementSeq: number
  /** A published item this list will show (or refetch for). Distinct ids only. */
  readonly noteNew: (id: string) => void
  /** An item retracted: no longer new (a later restore is new again). */
  readonly forget: (id: string) => void
}

export function useNewItemTracker(resetKey: string): NewItemTracker {
  const [newItemCount, setNewItemCount] = useState(0)
  const [announced, setAnnounced] = useState({ message: '', seq: 0 })
  const seenRef = useRef(new Set<string>())
  const pendingRef = useRef(new Set<string>())
  const coalescerRef = useRef<ReturnType<typeof createAnnouncementCoalescer> | null>(null)

  useEffect(() => {
    const coalescer = createAnnouncementCoalescer(count => {
      setAnnounced(previous => ({
        message: defaultNewItemsMessage(count),
        seq: previous.seq + 1,
      }))
    })
    coalescerRef.current = coalescer
    return () => {
      coalescer.dispose()
      coalescerRef.current = null
      // A different list starts clean (also resets per-exercise state on a switch).
      seenRef.current = new Set()
      pendingRef.current = new Set()
      setNewItemCount(0)
      setAnnounced({ message: '', seq: 0 })
    }
  }, [resetKey])

  const noteNew = useCallback((id: string) => {
    if (seenRef.current.has(id)) return
    seenRef.current.add(id)
    pendingRef.current.add(id)
    setNewItemCount(pendingRef.current.size)
    coalescerRef.current?.add(1)
  }, [])

  const forget = useCallback((id: string) => {
    seenRef.current.delete(id)
    if (pendingRef.current.delete(id)) setNewItemCount(pendingRef.current.size)
  }, [])

  const clearNewItems = useCallback(() => {
    pendingRef.current.clear()
    setNewItemCount(0)
  }, [])

  return {
    newItemCount,
    clearNewItems,
    announcement: announced.message,
    announcementSeq: announced.seq,
    noteNew,
    forget,
  }
}

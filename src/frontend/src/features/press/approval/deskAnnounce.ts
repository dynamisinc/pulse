/**
 * features/press/approval/deskAnnounce.ts
 * ---------------------------------------------------------------------------
 * ONE POLITE REGION PER PAGE (press-room story 10; NFR-001): a page that has its own activity
 * region hands its `announce` to the channel, and the desk strip speaks its new arrivals
 * through it instead of mounting a second region.
 *
 * World: participant. No UI.
 */

import { createContext, useContext, useEffect, useRef } from 'react'

export type Announce = (text: string) => void

export interface DeskSink {
  readonly announce: Announce
}

export const DeskSinkContext = createContext<(sink: DeskSink | null) => void>(() => undefined)

/** Route the desk's arrival sentences into this page's region while it is mounted. */
export function useDeskArrivals(announce: Announce): void {
  const setSink = useContext(DeskSinkContext)
  const latest = useRef(announce)
  useEffect(() => {
    latest.current = announce
  })
  useEffect(() => {
    setSink({ announce: text => latest.current(text) })
    return () => setSink(null)
  }, [setSink])
}

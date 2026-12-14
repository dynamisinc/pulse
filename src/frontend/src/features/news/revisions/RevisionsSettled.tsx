/**
 * features/news/revisions/RevisionsSettled.tsx
 * ---------------------------------------------------------------------------
 * Provider for the container's "the first read after mount has settled" signal (news 08, W-001).
 * A re-opened article renders its cached copy first and `refetchOnMount` then delivers the
 * current one; corrections that arrived while the reader was away show up in that result and
 * must NOT be announced as "added" (the AC covers a change arriving while the page is open).
 * The correction slot takes its baseline only once this is true. Hooks: `revisionsSettledContext`.
 * World: participant.
 */

import type { ReactNode } from 'react'
import { RevisionsSettledContext } from './revisionsSettledContext'

export function RevisionsSettledProvider({
  settled,
  children,
}: {
  readonly settled: boolean
  readonly children: ReactNode
}) {
  return (
    <RevisionsSettledContext.Provider value={settled}>{children}</RevisionsSettledContext.Provider>
  )
}

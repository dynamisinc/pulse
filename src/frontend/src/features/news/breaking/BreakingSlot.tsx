/**
 * features/news/breaking/BreakingSlot.tsx
 * ---------------------------------------------------------------------------
 * The article's breaking slot (news-network 07; NWS-012, D3-P1 slot 3, D3-P4). Typed to
 * `ArticleSlotComponent` (`{ item, skin }`); `ArticlePage` mounts it above the head block.
 *
 * EMPTY BY DEFAULT. When `item.payload.breaking` is null / absent / malformed the component
 * returns `null`: no element, no spacing, no landmark, no hidden region (the head is not pushed
 * down). It fills only from the controller's own `payload.breaking.text`, via `BreakingBanner`.
 *
 * LIVE CHANGE. The article container's item read is refetched on `ContentRevised`, so this slot
 * re-renders with the new payload: it appears, changes or clears with no reload.
 *  - appears or changes while the page is open: a visually hidden POLITE status region reads the
 *    skin's label plus the controller's text ONCE. Never assertive (the alert bar owns that).
 *  - present at first render (first load, a shared link): nothing is announced.
 *  - cleared: the banner and its region unmount; nothing is announced.
 * The announcement is deferred a beat so the region exists, empty, before its text arrives (a
 * region inserted already holding text is often not spoken), and a quick A -> B change speaks
 * only B (coalesced by clearing the pending timer). The "already announced" ref is only advanced
 * when the timer fires, so StrictMode's mount / cleanup / mount cannot swallow the announcement.
 *
 * GEOMETRY. The slot sits between the masthead and `<main>`, outside `ArticleGrid`, so its
 * own `.well` repeats the grid's well (see `BreakingSlot.module.css`); the banner stays unpadded.
 *
 * ZERO PLATFORM CHROME. The only strings in the DOM are `skin.breaking.vocabulary` and the
 * controller's text (the region repeats those two, nothing else).
 *
 * World: participant. No COBRA, no MUI.
 */

import { useEffect, useRef, useState } from 'react'
import { BreakingBanner } from './BreakingBanner'
import { breakingTextOf } from './breakingModel'
import type { ArticleSlotProps } from '../article/articleTypes'
import styles from './BreakingSlot.module.css'

/** Time the empty region has in the DOM before its text is set (ms). */
export const BREAKING_ANNOUNCE_DELAY_MS = 150

export function BreakingSlot({ item, skin }: ArticleSlotProps) {
  const text = breakingTextOf(item.payload)
  const label = skin.breaking.vocabulary.trim()
  const [spoken, setSpoken] = useState<string | null>(null)
  // What the page has already settled on: the first render's text is "already there".
  const settled = useRef<string | null>(text)

  useEffect(() => {
    if (text === settled.current) return undefined
    if (text === null) {
      settled.current = null
      setSpoken(null)
      return undefined
    }
    const timer = setTimeout(() => {
      settled.current = text
      setSpoken(label === '' ? text : `${label} ${text}`)
    }, BREAKING_ANNOUNCE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [text, label])

  if (text === null) return null
  return (
    <div className={styles.slot} data-breaking-slot data-breaking-style={skin.breaking.style}>
      <div className={styles.well}>
        <BreakingBanner text={text} skin={skin} />
        <div
          className={styles.srOnly}
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-testid="breaking-announcer"
        >
          {spoken ?? ''}
        </div>
      </div>
    </div>
  )
}

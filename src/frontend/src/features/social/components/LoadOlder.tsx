/**
 * features/social/components/LoadOlder.tsx
 * ---------------------------------------------------------------------------
 * The "Load older posts" control under a paged list (feeds-discovery/08, #345; NFR-001).
 * Participant world (Pulse Social skin): plain elements + a scoped CSS Module, no COBRA, no MUI.
 *
 * Mount it once per list and leave it mounted (with a `key` for what is listed, if that changes):
 * it owns the polite region that says how many posts
 * a press added. (The posts themselves are not announced, or a screen reader would read a page.)
 *
 * NO SCROLL JUMP. Posts are added above this control and below the reader, and nothing here
 * scrolls. The button stays focusable while loading (`aria-disabled`, not `disabled`), and when
 * the last page removes it, focus moves to the end-of-list line instead of falling to `<body>`.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import styles from './LoadOlder.module.css'

export interface LoadOlderProps {
  readonly hasMore: boolean
  readonly loading: boolean
  readonly failed: boolean
  readonly onLoad: () => void
  /** How many posts the list shows; the announcement is how much a press raised it by. */
  readonly shown: number
  /** What is loaded, in the plural: "posts" (default) or "results". */
  readonly noun?: 'posts' | 'results'
  /** Test id prefix, for a page holding more than one list. */
  readonly testId?: string
}

function added(count: number, noun: string): string {
  return `Loaded ${count} older ${count === 1 ? noun.slice(0, -1) : noun}`
}

export function LoadOlder({
  hasMore,
  loading,
  failed,
  onLoad,
  shown,
  noun = 'posts',
  testId = 'load-older',
}: LoadOlderProps) {
  const [announcement, setAnnouncement] = useState('')
  const [reachedEnd, setReachedEnd] = useState(false)
  // How many posts were shown at the press, until that page settles.
  const shownAtPress = useRef<number | null>(null)
  // Whether focus is on the button, or was when it was removed: the browser blurs it on the way
  // out, naming no next element, so only a move to another element clears this.
  const hadFocus = useRef(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const endRef = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    if (loading || shownAtPress.current === null) return
    const count = shown - shownAtPress.current
    shownAtPress.current = null
    if (failed) return
    setReachedEnd(!hasMore)
    if (count > 0) setAnnouncement(added(count, noun))
    else if (!hasMore) setAnnouncement(`No older ${noun}`)
  }, [loading, shown, failed, hasMore, noun])

  useLayoutEffect(() => {
    if (!reachedEnd || !hadFocus.current) return
    hadFocus.current = false
    const active = document.activeElement
    if (active === null || active === document.body) endRef.current?.focus({ preventScroll: true })
  }, [reachedEnd])

  // More to load again (the list was read afresh): the end-of-list line no longer holds.
  if (hasMore && reachedEnd) setReachedEnd(false)

  const press = () => {
    if (loading) return
    hadFocus.current = document.activeElement === buttonRef.current
    shownAtPress.current = shown
    setAnnouncement('')
    onLoad()
  }

  return (
    <>
      <div role="status" aria-live="polite" className={styles.srOnly} data-testid={`${testId}-status`}>
        {announcement}
      </div>
      {failed && !loading && (
        <p className={styles.failed} role="alert">{`Older ${noun} couldn’t be loaded.`}</p>
      )}
      {hasMore && (
        <button
          ref={buttonRef}
          type="button"
          className={styles.button}
          aria-disabled={loading}
          onClick={press}
          onFocus={() => { hadFocus.current = true }}
          onBlur={event => { if (event.relatedTarget !== null) hadFocus.current = false }}
          data-testid={testId}
        >
          {loading ? `Loading older ${noun}…` : failed ? 'Try again' : `Load older ${noun}`}
        </button>
      )}
      {!hasMore && reachedEnd && (
        <p ref={endRef} tabIndex={-1} className={styles.end}>{`No older ${noun}.`}</p>
      )}
    </>
  )
}

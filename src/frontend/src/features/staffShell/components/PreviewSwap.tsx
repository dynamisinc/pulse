/**
 * features/staffShell/components/PreviewSwap.tsx
 * ---------------------------------------------------------------------------
 * "Preview as participant" for a surface that holds input (exercise-portal story
 * 24: Portal setup, the Top Stories board). Unlike the console's swap, the
 * surface STAYS MOUNTED, hidden and `inert`, while the stage is up, so typed
 * unsaved input survives Exit; the work area's scroll position is put back too.
 *
 * Must sit inside a `PreviewProvider` and the staff shell's work area.
 * World: staff. It renders no participant content itself.
 */

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { usePreview, type PreviewChannel } from '../previewContext'
import { UnsavedInputContext } from '../previewUnsaved'
import { PreviewAsParticipant } from './PreviewAsParticipant'

export interface PreviewSwapProps {
  /** The channel the preview opens on from this surface. */
  readonly defaultChannel: PreviewChannel
  readonly children: ReactNode
}

export function PreviewSwap({ defaultChannel, children }: PreviewSwapProps) {
  const { active } = usePreview()
  const keptRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef(0)
  const [unsavedHolds, setUnsavedHolds] = useState(0)

  const holdUnsaved = useCallback(() => {
    setUnsavedHolds(count => count + 1)
    return () => setUnsavedHolds(count => Math.max(0, count - 1))
  }, [])

  // The work area is the scroll container. Record where the surface was scrolled to while it
  // shows, and put it back after the preview (which starts at the top).
  useLayoutEffect(() => {
    const scroller = keptRef.current?.closest<HTMLElement>('[data-testid="staff-shell-work-area"]')
    if (!scroller) return undefined
    if (active) {
      scroller.scrollTop = 0
      return undefined
    }
    scroller.scrollTop = scrollRef.current
    const record = () => {
      scrollRef.current = scroller.scrollTop
    }
    scroller.addEventListener('scroll', record)
    return () => scroller.removeEventListener('scroll', record)
  }, [active])

  return (
    <UnsavedInputContext.Provider value={holdUnsaved}>
      <div
        ref={keptRef}
        data-testid="preview-kept-surface"
        hidden={active}
        inert={active}
        // `contents` keeps the surface's own layout; it must not apply while hidden.
        style={active ? undefined : { display: 'contents' }}
      >
        {children}
      </div>
      {active && (
        <PreviewAsParticipant
          defaultChannel={defaultChannel}
          hasUnsavedInput={unsavedHolds > 0}
        />
      )}
    </UnsavedInputContext.Provider>
  )
}

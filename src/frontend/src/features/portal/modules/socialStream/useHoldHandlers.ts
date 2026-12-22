/**
 * features/portal/modules/socialStream/useHoldHandlers.ts
 * ---------------------------------------------------------------------------
 * "Never move an item under the pointer or focus" (exercise-portal story 10): the
 * handlers for the container of a coalesced list. When a focused item is removed, focus
 * moves to the container (give it `tabIndex={-1}`) instead of falling to the page.
 * Participant world, no UI.
 */

import { useLayoutEffect, useMemo, useRef, type FocusEvent } from 'react'
import type { Coalescer } from './coalescer'

export function useHoldHandlers<T>(store: Coalescer<T>, revision: unknown) {
  const ref = useRef<HTMLDivElement>(null)
  const focusInside = useRef(false)

  // A focused item that was removed (or a list that unmounted) sends no blur.
  useLayoutEffect(() => {
    const node = ref.current
    if (node === null) {
      focusInside.current = false
      store.setHeld('pointer', false)
      store.setHeld('focus', false)
    } else if (focusInside.current && !node.contains(document.activeElement)) {
      node.focus({ preventScroll: true })
    }
  }, [store, revision])

  const handlers = useMemo(
    () => ({
      onPointerEnter: () => store.setHeld('pointer', true),
      onPointerLeave: () => store.setHeld('pointer', false),
      onFocus: () => {
        focusInside.current = true
        store.setHeld('focus', true)
      },
      onBlur: (event: FocusEvent<HTMLDivElement>) => {
        if (event.currentTarget.contains(event.relatedTarget)) return
        focusInside.current = false
        store.setHeld('focus', false)
      },
    }),
    [store],
  )

  return { ref, ...handlers }
}

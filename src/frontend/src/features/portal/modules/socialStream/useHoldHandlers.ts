/**
 * features/portal/modules/socialStream/useHoldHandlers.ts
 * ---------------------------------------------------------------------------
 * "Never move an item under the pointer or focus" (exercise-portal story 10): the
 * handlers for the container of a coalesced list. When a focused item is removed, focus
 * moves to the container (give it `tabIndex={-1}`) instead of falling to the page.
 *
 * WHAT HOLDS. Focus on a child of the list, or on the container when it is visibly
 * focused: a tap on empty list space, and the refocus after a removal, do not. React
 * events bubble out of portals, so focus inside a dialog opened from a card (the Edited
 * history) still counts as inside; a blur is therefore released in a later TASK, and
 * cancelled if focus arrives (a browser runs microtasks between `focusout` and `focusin`).
 * Participant world, no UI.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, type FocusEvent } from 'react'
import type { Coalescer } from './coalescer'

export function useHoldHandlers<T>(store: Coalescer<T>, revision: unknown) {
  const ref = useRef<HTMLDivElement>(null)
  const focusInside = useRef(false)
  const refocusing = useRef(false)
  const releasing = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => () => clearTimeout(releasing.current), [])

  // A focused item that was removed (or a list that unmounted) sends no blur.
  useLayoutEffect(() => {
    const node = ref.current
    if (node === null) {
      focusInside.current = false
      store.setHeld('pointer', false)
      store.setHeld('focus', false)
    } else if (
      focusInside.current &&
      (document.activeElement === null || document.activeElement === document.body)
    ) {
      // Only when focus fell to the page: never pulled out of a dialog or another control.
      refocusing.current = true
      node.focus({ preventScroll: true })
      refocusing.current = false
    }
  }, [store, revision])

  const handlers = useMemo(
    () => ({
      onPointerEnter: () => store.setHeld('pointer', true),
      onPointerLeave: () => store.setHeld('pointer', false),
      onFocus: (event: FocusEvent<HTMLDivElement>) => {
        clearTimeout(releasing.current)
        focusInside.current = true
        const container = event.target === event.currentTarget
        const holds = !container ||
          (!refocusing.current && event.currentTarget.matches(':focus-visible'))
        store.setHeld('focus', holds)
      },
      onBlur: (event: FocusEvent<HTMLDivElement>) => {
        if (event.currentTarget.contains(event.relatedTarget)) return
        clearTimeout(releasing.current)
        releasing.current = setTimeout(() => {
          focusInside.current = false
          store.setHeld('focus', false)
        }, 0)
      },
    }),
    [store],
  )

  return { ref, ...handlers }
}

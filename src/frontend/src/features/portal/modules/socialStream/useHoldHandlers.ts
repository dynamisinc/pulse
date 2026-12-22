/**
 * features/portal/modules/socialStream/useHoldHandlers.ts
 * ---------------------------------------------------------------------------
 * "Never move an item under the pointer or focus" (exercise-portal story 10): the
 * handlers for the container of a coalesced list. Participant world, no UI.
 */

import { useEffect, useMemo, useRef, type FocusEvent } from 'react'
import type { Coalescer } from './coalescer'

export function useHoldHandlers<T>(store: Coalescer<T>, revision: unknown) {
  const ref = useRef<HTMLDivElement>(null)

  // A focused item that was removed (or a list that unmounted) sends no blur: release it.
  useEffect(() => {
    const node = ref.current
    if (node === null) {
      store.setHeld('pointer', false)
      store.setHeld('focus', false)
    } else if (!node.contains(document.activeElement)) {
      store.setHeld('focus', false)
    }
  }, [store, revision])

  const handlers = useMemo(
    () => ({
      onPointerEnter: () => store.setHeld('pointer', true),
      onPointerLeave: () => store.setHeld('pointer', false),
      onFocus: () => store.setHeld('focus', true),
      onBlur: (event: FocusEvent<HTMLDivElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget)) store.setHeld('focus', false)
      },
    }),
    [store],
  )

  return { ref, ...handlers }
}

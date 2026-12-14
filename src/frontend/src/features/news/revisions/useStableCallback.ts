/**
 * features/news/revisions/useStableCallback.ts
 * ---------------------------------------------------------------------------
 * A function with a stable identity that always calls the latest `fn` (absent means a no-op), so
 * an effect that announces does not re-run because a context value changed identity.
 * World: participant. No UI.
 */

import { useCallback, useEffect, useRef } from 'react'

export function useStableCallback<A extends unknown[]>(
  fn: ((...args: A) => void) | undefined,
): (...args: A) => void {
  const latest = useRef(fn)
  useEffect(() => {
    latest.current = fn
  })
  return useCallback((...args: A) => latest.current?.(...args), [])
}

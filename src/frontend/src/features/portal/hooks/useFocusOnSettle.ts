/**
 * features/portal/hooks/useFocusOnSettle.ts
 * ---------------------------------------------------------------------------
 * Puts focus on the portal's `h1` once the page has its data (exercise-portal
 * story 17; NFR-001). A channel switch is already handled by the router
 * (`useChannelSwitchFocus`), but it waits only a short while for a late
 * heading, and on the landing entry it moves nothing. So when the view changes
 * to one with a heading (the masthead's `h1`, or the unavailable screen's),
 * including straight from unavailable to the page after a retry, focus
 * follows IF nobody has put it anywhere: it is on `body`, or on a
 * programmatic scope that contains the portal (the world-level
 * `RouteFocusScope`, the router's scope, our own). Focus the reader has moved
 * to a control is never taken. The first render (which may already be the page,
 * from cached data) is left to the router.
 *
 * World: participant. No UI.
 */

import { useLayoutEffect, useRef, type RefObject } from 'react'

export type PortalView = 'loading' | 'ready' | 'unavailable'

export function useFocusOnSettle(scopeRef: RefObject<HTMLElement | null>, view: PortalView): void {
  const previousView = useRef(view)

  useLayoutEffect(() => {
    const before = previousView.current
    previousView.current = view
    if (view === 'loading' || view === before) return
    const scope = scopeRef.current
    if (scope === null) return
    const active = document.activeElement
    if (active !== null && active !== document.body && !active.contains(scope)) return
    const heading = scope.querySelector<HTMLElement>('h1')
    if (heading === null) return
    if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1')
    heading.focus({ preventScroll: true })
  }, [view, scopeRef])
}

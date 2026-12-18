/**
 * features/press/routeTable.ts
 * ---------------------------------------------------------------------------
 * The press route table and its pure matcher (press-room story 07 mounts the channel with the
 * composer routes only; story 09 EXTENDS this table with the wire, newsrooms and the release
 * page). `routes.tsx` renders the views; this file only decides WHICH view a pathname is, so
 * the tests and the component share one answer (the same shape as `features/news/routeTable`).
 *
 *   /press/compose                  a new release
 *   /press/compose/:releaseId       an existing draft / returned release
 *
 * Story 09 adds entries to `PRESS_ROUTES` (and cases to `PressRouteMatch`); nothing else here
 * changes. Anything unmatched is `{ kind: 'unknown' }` (the participant not-found).
 *
 * World: participant. No UI.
 */

import { matchRoutes, type RouteObject } from 'react-router-dom'

export type PressRouteMatch =
  | { readonly kind: 'compose'; readonly releaseId: string | null }
  | { readonly kind: 'unknown' }

/** The table. Order is irrelevant: the router ranks by specificity. */
export const PRESS_ROUTES: readonly RouteObject[] = [
  { id: 'compose', path: '/press/compose' },
  { id: 'composeRelease', path: '/press/compose/:releaseId' },
]

/** Which press view a pathname is. */
export function matchPressRoute(pathname: string): PressRouteMatch {
  const matches = matchRoutes([...PRESS_ROUTES], { pathname })
  const match = matches?.[matches.length - 1]
  switch (match?.route.id) {
    case 'compose':
      return { kind: 'compose', releaseId: null }
    case 'composeRelease': {
      const releaseId = match.params.releaseId
      return releaseId ? { kind: 'compose', releaseId } : { kind: 'unknown' }
    }
    default:
      return { kind: 'unknown' }
  }
}

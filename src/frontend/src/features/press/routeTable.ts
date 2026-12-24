/**
 * features/press/routeTable.ts
 * ---------------------------------------------------------------------------
 * The press route table and its pure matcher (press-room story 07 mounted the composer routes;
 * story 09 added the wire, newsrooms and the release page). `routes.tsx` renders the views; this
 * file only decides WHICH view a pathname is, so
 * the tests and the component share one answer (the same shape as `features/news/routeTable`).
 *
 *   /press                          the wire
 *   /press/:outletSlug              an org newsroom
 *   /press/:outletSlug/:contentSlug a release
 *   /press/compose                  a new release
 *   /press/compose/:releaseId       an existing draft / returned release
 *   /press/compose/:releaseId/revise update a published release (story 11)
 *   /press/approvals                the approver inbox (story 10)
 *   /press/approvals/:releaseId     one release under review (story 10)
 *
 * Static segments outrank params, so `compose` is never read as a newsroom slug. Anything
 * unmatched is `{ kind: 'unknown' }` (the participant not-found).
 *
 * World: participant. No UI.
 */

import { matchRoutes, type RouteObject } from 'react-router-dom'

export type PressRouteMatch =
  | { readonly kind: 'wire' }
  | { readonly kind: 'newsroom'; readonly outletSlug: string }
  | { readonly kind: 'release'; readonly outletSlug: string; readonly contentSlug: string }
  | { readonly kind: 'compose'; readonly releaseId: string | null }
  | { readonly kind: 'revise'; readonly releaseId: string }
  | { readonly kind: 'approvals' }
  | { readonly kind: 'approvalReview'; readonly releaseId: string }
  | { readonly kind: 'unknown' }

/** The table. Order is irrelevant: the router ranks by specificity. */
export const PRESS_ROUTES: readonly RouteObject[] = [
  { id: 'wire', path: '/press' },
  { id: 'newsroom', path: '/press/:outletSlug' },
  { id: 'release', path: '/press/:outletSlug/:contentSlug' },
  { id: 'compose', path: '/press/compose' },
  { id: 'composeRelease', path: '/press/compose/:releaseId' },
  { id: 'revise', path: '/press/compose/:releaseId/revise' },
  { id: 'approvals', path: '/press/approvals' },
  { id: 'approvalReview', path: '/press/approvals/:releaseId' },
]

/** Which press view a pathname is. */
export function matchPressRoute(pathname: string): PressRouteMatch {
  const matches = matchRoutes([...PRESS_ROUTES], { pathname })
  const match = matches?.[matches.length - 1]
  const { outletSlug, contentSlug } = match?.params ?? {}
  switch (match?.route.id) {
    case 'wire':
      return { kind: 'wire' }
    case 'newsroom':
      return outletSlug ? { kind: 'newsroom', outletSlug } : { kind: 'unknown' }
    case 'release':
      return outletSlug && contentSlug
        ? { kind: 'release', outletSlug, contentSlug }
        : { kind: 'unknown' }
    case 'compose':
      return { kind: 'compose', releaseId: null }
    case 'composeRelease': {
      const releaseId = match.params.releaseId
      return releaseId ? { kind: 'compose', releaseId } : { kind: 'unknown' }
    }
    case 'revise': {
      const releaseId = match.params.releaseId
      return releaseId ? { kind: 'revise', releaseId } : { kind: 'unknown' }
    }
    case 'approvals':
      return { kind: 'approvals' }
    case 'approvalReview': {
      const releaseId = match.params.releaseId
      return releaseId ? { kind: 'approvalReview', releaseId } : { kind: 'unknown' }
    }
    default:
      return { kind: 'unknown' }
  }
}

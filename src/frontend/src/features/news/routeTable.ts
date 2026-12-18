/**
 * features/news/routeTable.ts
 * ---------------------------------------------------------------------------
 * The news route table and its pure matcher (news-network 02). `routes.tsx` renders the views;
 * this file only decides WHICH view a pathname is, so the tests and the component share one
 * answer. Matching is by SEGMENT COUNT and no slug is reserved: see `routes.tsx`.
 *
 * World: participant. No UI.
 */

import { matchRoutes, type RouteObject } from 'react-router-dom'

export type NewsRouteMatch =
  | { readonly kind: 'index' }
  | { readonly kind: 'home'; readonly outletSlug: string }
  | { readonly kind: 'section'; readonly outletSlug: string; readonly category: string }
  | { readonly kind: 'article'; readonly outletSlug: string; readonly contentSlug: string }
  | { readonly kind: 'unknown' }

/** The table. Order is irrelevant: the router ranks by specificity, then segment count. */
export const NEWS_ROUTES: readonly RouteObject[] = [
  { id: 'index', path: '/news' },
  { id: 'home', path: '/news/:outletSlug' },
  { id: 'section', path: '/news/:outletSlug/section/:category' },
  { id: 'article', path: '/news/:outletSlug/:contentSlug' },
]

/** Which news view a pathname is (pure; the component below and the tests share it). */
export function matchNewsRoute(pathname: string): NewsRouteMatch {
  const matches = matchRoutes([...NEWS_ROUTES], { pathname })
  const match = matches?.[matches.length - 1]
  const { outletSlug, contentSlug, category } = match?.params ?? {}
  switch (match?.route.id) {
    case 'index':
      return { kind: 'index' }
    case 'home':
      return outletSlug ? { kind: 'home', outletSlug } : { kind: 'unknown' }
    case 'section':
      return outletSlug && category ? { kind: 'section', outletSlug, category } : { kind: 'unknown' }
    case 'article':
      return outletSlug && contentSlug
        ? { kind: 'article', outletSlug, contentSlug }
        : { kind: 'unknown' }
    default:
      return { kind: 'unknown' }
  }
}

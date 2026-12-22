/**
 * features/weather/routes/routeTable.ts
 * ---------------------------------------------------------------------------
 * The weather route table and its pure matcher (weather-source story 06; FC-4). `WeatherRouteView`
 * renders the pages; this file only decides WHICH page a pathname is, so the component and the
 * tests share one answer.
 *
 *   /weather                           site, default zone          (story 08)
 *   /weather/zones/:zoneSlug           site, one zone              (story 08)
 *   /weather/:outletSlug/:contentSlug  product / forecast permalink (story 09)
 *   /weather/:outletSlug               an outlet's home: the server's `homeRoute` for the Weather
 *                                      Desk. The frame redirects it to `/weather` when the
 *                                      slug is a real weather outlet; else the not-found.
 *
 * `/weather/zones/:zoneSlug` is static-first: the router ranks the literal `zones` segment above
 * a param, so `/weather/zones/x` is a zone and never a permalink for an outlet slugged "zones".
 * KNOWN LIMIT (L-5): the frontend therefore treats `zones` as reserved. The server reserves only
 * `staff` as an outlet slug, so an outlet slugged `zones` would have every permalink resolve as a
 * zone page here. The one Weather Desk outlet is `weather-desk`, so it cannot happen with seeded
 * data; the server-side reservation is a recorded follow-up.
 * Anything else (one extra segment, three or more, a bad path) is `unknown`: the participant
 * not-found.
 *
 * World: participant. No UI.
 */

import { matchRoutes, type RouteObject } from 'react-router-dom'

export type WeatherRouteMatch =
  | { readonly kind: 'site' }
  | { readonly kind: 'zone'; readonly zoneSlug: string }
  | { readonly kind: 'outletHome'; readonly outletSlug: string }
  | { readonly kind: 'product'; readonly outletSlug: string; readonly contentSlug: string }
  | { readonly kind: 'unknown' }

export const WEATHER_ROUTES: readonly RouteObject[] = [
  { id: 'site', path: '/weather' },
  { id: 'zone', path: '/weather/zones/:zoneSlug' },
  { id: 'product', path: '/weather/:outletSlug/:contentSlug' },
  { id: 'outletHome', path: '/weather/:outletSlug' },
]

/** Which weather page a pathname is. Params come back decoded. */
export function matchWeatherRoute(pathname: string): WeatherRouteMatch {
  const matches = matchRoutes([...WEATHER_ROUTES], { pathname })
  const match = matches?.[matches.length - 1]
  const { zoneSlug, outletSlug, contentSlug } = match?.params ?? {}
  switch (match?.route.id) {
    case 'site':
      return { kind: 'site' }
    case 'zone':
      return zoneSlug ? { kind: 'zone', zoneSlug } : { kind: 'unknown' }
    case 'outletHome':
      return outletSlug ? { kind: 'outletHome', outletSlug } : { kind: 'unknown' }
    case 'product':
      return outletSlug && contentSlug
        ? { kind: 'product', outletSlug, contentSlug }
        : { kind: 'unknown' }
    default:
      return { kind: 'unknown' }
  }
}

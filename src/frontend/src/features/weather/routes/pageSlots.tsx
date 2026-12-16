/**
 * features/weather/routes/pageSlots.tsx
 * ---------------------------------------------------------------------------
 * THE SEAM stories 08 and 09 plug into. Story 06 owns the frame (mount, outlet lookup, skin,
 * masthead, layout, routes, error boundary); the PAGES are theirs. Until they land each slot is a
 * placeholder: a real `h1` and nothing else. BOTH are now built.
 *
 *   WeatherSiteSlot     story 08 (built: `pages/WeatherSiteContainer`). Receives `zoneSlug`
 *                       (undefined = the default zone).
 *   WeatherProductSlot  story 09 (built: `pages/ProductPageContainer`). Receives `outletSlug` and
 *                       `contentSlug` (the frame has already
 *                       checked the outlet slug against the weather outlets).
 *
 * THE CONTRACT FOR A PAGE. A slot returns exactly ONE `WeatherPageShell` whose `state` follows
 * its own data:
 *
 *   loading            <WeatherPageShell state="pending" title="..." />     bare placeholder
 *   unknown zone, unknown / draft / scheduled / other-exercise permalink:
 *                      <WeatherPageShell state="not-found" title="..." />   bare ChannelNotFound,
 *                      identical to the router's disabled-channel not-found, no masthead ever
 *   data               <WeatherPageShell state="ready" title="Zone / headline">...
 *
 * Never render `ChannelNotFound` or the masthead yourself, never call `useChannelTitle` in the
 * slot (the shell sets the title only when `ready`; see `WeatherPageShell` for why), and never
 * mount your own skin scope. Read the outlet with `useWeatherOutlet()` if you need it. The two
 * slots are keyed by exercise id and params in `WeatherRouteView`, so no state crosses an
 * exercise switch or a route.
 *
 * To plug in: change what a slot renders; keep its props. No other file here needs to change.
 *
 * World: participant. No COBRA, no MUI.
 */

import { ProductPageContainer } from '../pages/ProductPageContainer'
import { WeatherSiteContainer } from '../pages/WeatherSiteContainer'

export interface WeatherSiteSlotProps {
  /** `undefined` on `/weather` (the default zone). */
  readonly zoneSlug?: string
}

export interface WeatherProductSlotProps {
  readonly outletSlug: string
  readonly contentSlug: string
}

/** Story 08: the Weather Desk home (`pages/WeatherSiteContainer`: data, seam, page). */
export function WeatherSiteSlot({ zoneSlug }: WeatherSiteSlotProps) {
  return <WeatherSiteContainer zoneSlug={zoneSlug} />
}

/** Story 09: the product / forecast permalink (`pages/ProductPageContainer`: data, seam, page). */
export function WeatherProductSlot({ outletSlug, contentSlug }: WeatherProductSlotProps) {
  return <ProductPageContainer outletSlug={outletSlug} contentSlug={contentSlug} />
}

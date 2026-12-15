/**
 * features/weather/routes/WeatherRouteView.tsx
 * ---------------------------------------------------------------------------
 * Renders the page for an already-MATCHED, non-unknown weather route (the unknown case is
 * handled by `WeatherChannel`, OUTSIDE the skin scope, so the not-found keeps the exercise
 * brand). Each page is keyed by its own params so no state crosses routes.
 *
 * World: participant.
 */

import { WeatherProductSlot, WeatherSiteSlot } from './pageSlots'
import type { WeatherRouteMatch } from './routeTable'

export interface WeatherRouteViewProps {
  readonly match: Exclude<WeatherRouteMatch, { readonly kind: 'unknown' }>
}

export function WeatherRouteView({ match }: WeatherRouteViewProps) {
  switch (match.kind) {
    case 'site':
      return <WeatherSiteSlot key="site" />
    case 'zone':
      return <WeatherSiteSlot key={`zone/${match.zoneSlug}`} zoneSlug={match.zoneSlug} />
    case 'product':
      return (
        <WeatherProductSlot
          key={`${match.outletSlug}/${match.contentSlug}`}
          outletSlug={match.outletSlug}
          contentSlug={match.contentSlug}
        />
      )
  }
}

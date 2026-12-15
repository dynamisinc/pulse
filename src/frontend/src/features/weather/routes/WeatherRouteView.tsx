/**
 * features/weather/routes/WeatherRouteView.tsx
 * ---------------------------------------------------------------------------
 * Renders the page slot for an already-resolved weather route (unknown paths, unknown outlets
 * and the outlet-home redirect are handled by `WeatherChannel`, before any skin). Each slot is
 * keyed by the exercise id AND its own params (as news's routes are), so no state crosses an
 * exercise switch or a route. The exercise id is a React key only, never a URL.
 *
 * World: participant.
 */

import { useExerciseContext } from '@/core/exerciseContext'
import { WeatherProductSlot, WeatherSiteSlot } from './pageSlots'
import type { WeatherRouteMatch } from './routeTable'

export interface WeatherRouteViewProps {
  readonly match: Extract<WeatherRouteMatch, { readonly kind: 'site' | 'zone' | 'product' }>
}

export function WeatherRouteView({ match }: WeatherRouteViewProps) {
  const { exerciseId } = useExerciseContext()
  switch (match.kind) {
    case 'site':
      return <WeatherSiteSlot key={`${exerciseId}/site`} />
    case 'zone':
      return <WeatherSiteSlot key={`${exerciseId}/zone/${match.zoneSlug}`} zoneSlug={match.zoneSlug} />
    case 'product':
      return (
        <WeatherProductSlot
          key={`${exerciseId}/${match.outletSlug}/${match.contentSlug}`}
          outletSlug={match.outletSlug}
          contentSlug={match.contentSlug}
        />
      )
  }
}

/**
 * features/weather/pages/WeatherSiteContainer.tsx
 * ---------------------------------------------------------------------------
 * The data half of the Weather Desk home (weather-source story 08, #759): what `WeatherSiteSlot`
 * renders. It reads the site through `useWeatherSiteLive` and returns exactly ONE
 * `WeatherPageShell` whose `state` follows the read (the story 06 seam):
 *
 *   loading (incl. the unconfirmed cache, see the hook)  -> state="pending"
 *   unknown zone slug / zone deleted                      -> state="not-found" (the bare
 *                                                            participant not-found, no masthead)
 *   ready                                                 -> state="ready", title = the zone name
 *   read failed                                           -> the channel's own error state (retry)
 *
 * A zone choice navigates to the deep link `/weather/zones/:zoneSlug` (so the selection is
 * shareable and the back button works) and is remembered for the session. The router state flag
 * asks the new page to take focus on its heading.
 *
 * World: participant. No COBRA, no MUI.
 */

import { useCallback } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useExerciseContext } from '@/core/exerciseContext'
import { useWeatherSiteLive, type UseWeatherSiteLiveOptions } from '../hooks/useWeatherSiteLive'
import { rememberZone } from '../hooks/weatherZoneMemory'
import { WeatherPageShell } from '../layout/WeatherPageShell'
import { WeatherError } from '../layout/WeatherStates'
import { weatherZonePath } from '../routes/paths'
import { WeatherHomePage } from './WeatherHomePage'

export interface WeatherSiteContainerProps {
  /** `undefined` on `/weather` (the remembered zone, else the default zone). */
  readonly zoneSlug?: string
  /** Test seam: an injected stream connection (stable identity). */
  readonly stream?: UseWeatherSiteLiveOptions['stream']
}

interface FocusState {
  readonly focusHeading?: boolean
}

export function WeatherSiteContainer({ zoneSlug, stream }: WeatherSiteContainerProps) {
  const { exerciseId } = useExerciseContext()
  const navigate = useNavigate()
  const location = useLocation()
  const live = useWeatherSiteLive(zoneSlug, { stream })

  const onSelectZone = useCallback((slug: string) => {
    rememberZone(exerciseId, slug)
    const state: FocusState = { focusHeading: true }
    void navigate(weatherZonePath(slug), { state })
  }, [exerciseId, navigate])

  // The focus flag is one-shot: once used, drop it from the history entry (a replace to the same
  // location), so back / forward to this entry never steals focus again.
  const consumeFocusFlag = useCallback(() => {
    void navigate(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: null },
    )
  }, [navigate, location.pathname, location.search, location.hash])

  if (live.status === 'loading') return <WeatherPageShell state="pending" title="Weather" />
  if (live.status === 'not-found') return <WeatherPageShell state="not-found" title="Weather" />
  if (live.status === 'error' || live.site === undefined) {
    return <WeatherError onRetry={live.retry} />
  }
  const focusHeading = (location.state as FocusState | null)?.focusHeading === true
  return (
    <WeatherPageShell state="ready" title={live.site.zone.name}>
      <WeatherHomePage
        site={live.site}
        onSelectZone={onSelectZone}
        focusHeading={focusHeading}
        onHeadingFocused={consumeFocusFlag}
      />
    </WeatherPageShell>
  )
}

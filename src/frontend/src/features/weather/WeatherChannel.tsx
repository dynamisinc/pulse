/**
 * features/weather/WeatherChannel.tsx
 * ---------------------------------------------------------------------------
 * The Weather channel's root element (weather-source story 06; WX-001, D3-P1/P2, D7-001): what
 * the shell's channel router mounts at `/weather` once `index.ts` has registered it.
 *
 * WORLD AND SKIN. Participant. The channel has ONE outlet (The Weather Desk, F03/FU-8). The frame
 * resolves it, then each page slot returns a `WeatherPageShell`, which mounts `OutletSkinScope`
 * (masthead + `main`) only when the page is `ready`:
 *
 *   router: enablement guard (exercise brand)           <- NOT skinned
 *     WeatherThemeScope (pass-through)
 *       WeatherChannel > WeatherRouteBoundary
 *         unknown path                       -> ChannelNotFound   <- NOT skinned
 *         outlets loading / error / 404 / none -> pending / retry / ChannelNotFound  <- NOT skinned
 *         a permalink or outlet-home whose slug is not a weather outlet -> ChannelNotFound
 *         /weather/<real outlet slug>         -> redirect to /weather (the server's homeRoute)
 *         ready: WeatherOutletContext > page slot > WeatherPageShell
 *                  pending / not-found (slot's call) -> bare               <- NOT skinned
 *                  ready                             -> skin > masthead + main   <- skinned
 *
 * `themeScope` is a pass-through: the scope needs the outlet's `skinKey`/`skinOverrides`, which
 * exist only after the outlets read. The shell chrome and alert bar sit above the router and are
 * never inside any scope. Nothing here imports `@/theme/*` (COBRA) or MUI.
 *
 * SLUG RULE. Same as news's `useOutletLookup`: exact equality of the route's `:outletSlug` with
 * the outlet's `slug`. `/weather` and `/weather/zones/:zoneSlug` are the Weather Desk's by
 * definition (it is the channel's single outlet) and use the first outlet.
 *
 * FOCUS. A path change moves focus to the page's `h1` through foundation 12's
 * `useChannelSwitchFocus` (the key is the pathname; the first view is left alone).
 * ERRORS. `WeatherRouteBoundary` turns a render throw into the channel's retry state.
 */

import { useRef, type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { useOutlets } from '@/features/channels'
import { ChannelNotFound, ChannelPending } from '@/features/channels/routing'
import { useChannelSwitchFocus } from '@/features/participant-shell/channelRouter/useChannelSwitchFocus'
import './skin'
import { WeatherEmpty, WeatherError } from './layout/WeatherStates'
import { WeatherOutletContext } from './layout/weatherOutletContext'
import { WeatherRouteBoundary } from './routes/WeatherRouteBoundary'
import { WeatherRouteView } from './routes/WeatherRouteView'
import { WEATHER_SITE_PATH } from './routes/paths'
import { matchWeatherRoute, type WeatherRouteMatch } from './routes/routeTable'

/** No channel-wide scope: the Weather Desk's scope is mounted inside, once its outlet is known. */
export function WeatherThemeScope({ children }: { readonly children: ReactNode }) {
  return <>{children}</>
}

export function WeatherChannel() {
  const { pathname } = useLocation()
  const scopeRef = useRef<HTMLDivElement>(null)
  useChannelSwitchFocus(scopeRef, pathname)
  const match = matchWeatherRoute(pathname)

  return (
    <div ref={scopeRef} tabIndex={-1} data-weather-channel style={{ outline: 'none' }}>
      <WeatherRouteBoundary resetKey={pathname}>
        {match.kind === 'unknown' ? <ChannelNotFound /> : <WeatherOutletFrame match={match} />}
      </WeatherRouteBoundary>
    </div>
  )
}

interface WeatherOutletFrameProps {
  readonly match: Exclude<WeatherRouteMatch, { readonly kind: 'unknown' }>
}

function WeatherOutletFrame({ match }: WeatherOutletFrameProps) {
  const { status, outlets, refetch } = useOutlets('weather')
  if (status === 'loading') return <ChannelPending />
  if (status === 'error') return <WeatherError onRetry={() => void refetch()} />
  // A disabled channel, an unknown exercise and an empty outlet list are one answer.
  if (status === 'not-found' || outlets === undefined) return <ChannelNotFound />

  const bySlug = match.kind === 'product' || match.kind === 'outletHome'
  const outlet = bySlug
    ? outlets.find(candidate => candidate.slug === match.outletSlug)
    : outlets[0]
  if (outlet === undefined) {
    // Weather is in the nav but nothing is set up yet: say so calmly. "Page not found" behind
    // a tab the participant was just offered reads as a broken site.
    return match.kind === 'site' && outlets.length === 0 ? <WeatherEmpty /> : <ChannelNotFound />
  }
  if (match.kind === 'outletHome') return <Navigate to={WEATHER_SITE_PATH} replace />

  return (
    <WeatherOutletContext.Provider value={outlet}>
      <WeatherRouteView match={match} />
    </WeatherOutletContext.Provider>
  )
}

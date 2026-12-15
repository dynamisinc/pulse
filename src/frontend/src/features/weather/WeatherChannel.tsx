/**
 * features/weather/WeatherChannel.tsx
 * ---------------------------------------------------------------------------
 * The Weather channel's root element (weather-source story 06; WX-001, D3-P1/P2, D7-001): what
 * the shell's channel router mounts at `/weather` once `index.ts` has registered it.
 *
 * WORLD AND SKIN. Participant. The channel has ONE outlet (The Weather Desk, F03/FU-8), so unlike
 * news there is one skin; it is mounted with `OutletSkinScope` around the outlet's frame only:
 *
 *   router: enablement guard (exercise brand)           <- NOT skinned
 *     WeatherThemeScope (pass-through)
 *       WeatherChannel
 *         unknown path        -> ChannelNotFound          <- NOT skinned (exercise brand)
 *         outlets loading     -> ChannelPending           <- NOT skinned
 *         outlets not-found   -> ChannelNotFound          <- NOT skinned (disabled == unknown)
 *         outlets error       -> retry                    <- NOT skinned
 *         ready               -> OutletSkinScope > masthead + page   <- skinned
 *
 * `themeScope` is a pass-through because the scope needs the outlet's `skinKey`/`skinOverrides`,
 * which only exist after the outlets read. The shell chrome and the alert bar sit above the
 * router and are never inside any scope. Nothing here imports `@/theme/*` (COBRA) or MUI; a
 * static test scans the whole feature (and `twoWorldsSeparation.test.ts` does too).
 *
 * FOCUS. A path change moves focus to the page's `h1` through foundation 12's
 * `useChannelSwitchFocus` (the key is the pathname; the first view is left alone).
 *
 * PAGES. Stories 08 (site) and 09 (permalink) fill the slots in `routes/pageSlots.tsx`.
 */

import { useRef, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { OutletSkinScope, useOutlets } from '@/features/channels'
import { ChannelNotFound, ChannelPending } from '@/features/channels/routing'
import { useChannelSwitchFocus } from '@/features/participant-shell/channelRouter/useChannelSwitchFocus'
import './skin'
import { WeatherMasthead } from './layout/WeatherMasthead'
import { WeatherRouteView } from './routes/WeatherRouteView'
import { matchWeatherRoute } from './routes/routeTable'
import styles from './layout/layout.module.css'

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
      {match.kind === 'unknown' ? <ChannelNotFound /> : <WeatherOutletFrame match={match} />}
    </div>
  )
}

interface WeatherOutletFrameProps {
  readonly match: Exclude<ReturnType<typeof matchWeatherRoute>, { readonly kind: 'unknown' }>
}

function WeatherOutletFrame({ match }: WeatherOutletFrameProps) {
  const { status, outlets, refetch } = useOutlets('weather')
  if (status === 'loading') return <ChannelPending />
  if (status === 'error') {
    return (
      <section className={styles.status} role="alert" data-testid="weather-error">
        <h1>We could not load this page</h1>
        <p>Something went wrong. Please try again.</p>
        <button type="button" className={styles.retry} onClick={() => void refetch()}>
          Try again
        </button>
      </section>
    )
  }
  const outlet = outlets?.[0]
  // A disabled channel, an unknown exercise and an empty outlet list are one answer.
  if (status === 'not-found' || outlet === undefined) return <ChannelNotFound />

  return (
    <OutletSkinScope outlet={outlet}>
      <div className={styles.channel} data-testid="weather-channel-frame">
        <WeatherMasthead outlet={outlet} />
        <main className={styles.page} data-testid="weather-page">
          <WeatherRouteView match={match} />
        </main>
      </div>
    </OutletSkinScope>
  )
}

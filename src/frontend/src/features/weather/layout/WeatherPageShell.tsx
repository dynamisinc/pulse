/**
 * features/weather/layout/WeatherPageShell.tsx
 * ---------------------------------------------------------------------------
 * THE PAGE SEAM. Every weather page slot (stories 08, 09) returns ONE `WeatherPageShell`; the
 * shell decides what the participant sees around the page from the slot's own state:
 *
 *   state="pending"    a bare, unskinned loading placeholder (the router's `ChannelPending`)
 *   state="not-found"  the bare participant `ChannelNotFound`, outside the skin scope, with no
 *                      masthead: the SAME component the router renders for a disabled channel
 *                      (same DOM, same page title)
 *   state="ready"      the Weather Desk frame: `OutletSkinScope` > masthead + `main` > children
 *
 * WHY THIS SHAPE. A not-found must never be preceded by a flash of the masthead, and a page can
 * only know it is not-found after its data settles. If the frame drew the masthead and the slot
 * then asked it to swap (a context callback, or state set from a render), the masthead would
 * commit first, or React would see a setState during render. Here the slot's render IS the
 * decision: it returns the shell with the right `state`, so the masthead is never mounted until
 * `ready`, nothing is set during render, and a pending-then-not-found page never shows the skin.
 * (News does the same: the container returns a bare `ChannelNotFound` before it mounts a scope.)
 *
 * `title` is applied only in `ready` (the not-found sets its own "Page not found"). Slots must
 * not call `useChannelTitle` themselves for the same reason: a parent effect would override the
 * not-found title.
 *
 * World: participant. No COBRA, no MUI.
 */

import type { ReactNode } from 'react'
import { OutletSkinScope } from '@/features/channels'
import { ChannelNotFound, ChannelPending, useChannelTitle } from '@/features/channels/routing'
import { WeatherMasthead } from './WeatherMasthead'
import { useWeatherOutlet } from './weatherOutletContext'
import styles from './layout.module.css'

export type WeatherPageState = 'pending' | 'not-found' | 'ready'

export interface WeatherPageShellProps {
  readonly state: WeatherPageState
  /** The document title while `ready` (e.g. the zone name, the product headline). */
  readonly title: string
  readonly children?: ReactNode
}

function ReadyTitle({ title }: { readonly title: string }) {
  useChannelTitle(title)
  return null
}

export function WeatherPageShell({ state, title, children }: WeatherPageShellProps) {
  const outlet = useWeatherOutlet()
  // Outside the weather frame there is no outlet to skin with: the safe answer is not-found.
  if (state === 'pending') return <ChannelPending />
  if (state === 'not-found' || outlet === null) return <ChannelNotFound />
  return (
    <OutletSkinScope outlet={outlet}>
      <div className={styles.channel} data-testid="weather-channel-frame">
        <ReadyTitle title={title} />
        <WeatherMasthead outlet={outlet} />
        <main className={styles.page} data-testid="weather-page">
          {children}
        </main>
      </div>
    </OutletSkinScope>
  )
}

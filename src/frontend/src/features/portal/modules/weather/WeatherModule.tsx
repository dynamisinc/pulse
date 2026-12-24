/**
 * features/portal/modules/weather/WeatherModule.tsx
 * ---------------------------------------------------------------------------
 * The portal's Weather module (exercise-portal story 12, #776; PRT-003, WX-021,
 * D4-010, D2-005): weather story 10's `WeatherWidgetTile` inside a
 * `ModuleFrame`. The tile owns the read, the forecast / warning swap, the look
 * and the one polite live region; this adds no data call, no styling and no
 * announcer.
 *
 * STATUS comes from the tile's `onStatus`, so the tile stays mounted in every
 * state (`keepMounted`): unmounted it would read and report nothing. `loading`
 * holds the last settled state: before the first answer that is the skeleton;
 * afterwards (a retraction drops the cached summary) the frame stays put, so
 * the tile's empty live region is still there when the new content arrives.
 * A re-read still loading after {@link WEATHER_MODULE_STALL_MS} hides the
 * module, rather than leave a heading over an empty body, until it settles.
 * `error` and `not-found` hide the module (fail closed).
 *
 * "SEE ALL" opens the zone page the tile names, never `/weather`, which opens
 * the remembered zone and could show different warnings.
 *
 * CLICKS. The tile's links are plain router links, so their activations are
 * reported from the wrapper (PC-6). World: participant; no COBRA, no MUI.
 */

import { useCallback, useEffect, useState, type MouseEvent } from 'react'
import { WeatherWidgetTile, weatherZonePath, type WeatherWidgetTileProps } from '@/features/weather'
import { ModuleFrame, type ModuleFrameStatus, type PortalModuleProps } from '../../layout'

export const WEATHER_MODULE_TITLE = 'Weather'
/** How long a re-read may leave the frame empty before the module hides. */
export const WEATHER_MODULE_STALL_MS = 8_000

export interface WeatherModuleProps extends PortalModuleProps {
  /** Test seam: an injected stream connection (stable references). */
  readonly stream?: WeatherWidgetTileProps['stream']
}

interface TileReport {
  readonly status: ModuleFrameStatus
  readonly zoneSlug?: string
}

export function WeatherModule({ moduleId, trackClick, stream }: WeatherModuleProps) {
  const [report, setReport] = useState<TileReport>({ status: 'loading' })

  const [loading, setLoading] = useState(true)
  const [stalled, setStalled] = useState(false)

  const onStatus = useCallback<NonNullable<WeatherWidgetTileProps['onStatus']>>(
    (status, zoneSlug) => {
      setLoading(status === 'loading')
      // On every report, so each re-read starts unstalled.
      setStalled(false)
      if (status === 'loading') return
      setReport({ status: status === 'not-found' ? 'empty' : status, zoneSlug })
    },
    [],
  )

  // Only a re-read can stall into an empty box: before the first answer there is the skeleton.
  const rereading = loading && report.status === 'ready'
  useEffect(() => {
    if (!rereading) return undefined
    const timer = setTimeout(() => setStalled(true), WEATHER_MODULE_STALL_MS)
    return () => clearTimeout(timer)
  }, [rereading])

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element)) return
    const link = event.target.closest('a')
    if (link && event.currentTarget.contains(link)) trackClick()
  }

  return (
    <ModuleFrame
      moduleId={moduleId}
      title={WEATHER_MODULE_TITLE}
      // `rereading` too: the timer can fire after a settle is queued but before it commits.
      status={stalled && rereading ? 'empty' : report.status}
      seeAll={report.zoneSlug !== undefined}
      seeAllTo={report.zoneSlug === undefined ? undefined : weatherZonePath(report.zoneSlug)}
      keepMounted
    >
      <div onClick={onClick}>
        <WeatherWidgetTile onStatus={onStatus} stream={stream} />
      </div>
    </ModuleFrame>
  )
}

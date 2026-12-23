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
 * `error` and `not-found` hide the module (fail closed).
 *
 * "SEE ALL" opens the zone page the tile names, never `/weather`, which opens
 * the remembered zone and could show different warnings.
 *
 * CLICKS. The tile's links are plain router links, so their activations are
 * reported from the wrapper (PC-6). World: participant; no COBRA, no MUI.
 */

import { useCallback, useState, type MouseEvent } from 'react'
import { WeatherWidgetTile, weatherZonePath, type WeatherWidgetTileProps } from '@/features/weather'
import { ModuleFrame, type ModuleFrameStatus, type PortalModuleProps } from '../../layout'

export const WEATHER_MODULE_TITLE = 'Weather'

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

  const onStatus = useCallback<NonNullable<WeatherWidgetTileProps['onStatus']>>(
    (status, zoneSlug) => {
      if (status === 'loading') return
      setReport({ status: status === 'not-found' ? 'empty' : status, zoneSlug })
    },
    [],
  )

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element)) return
    const link = event.target.closest('a')
    if (link && event.currentTarget.contains(link)) trackClick()
  }

  return (
    <ModuleFrame
      moduleId={moduleId}
      title={WEATHER_MODULE_TITLE}
      status={report.status}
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

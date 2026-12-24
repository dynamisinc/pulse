/**
 * features/weather/widget/WeatherWidgetTile.tsx
 * ---------------------------------------------------------------------------
 * The weather widget tile (weather-source story 10, #761; WX-021, D4-010, NFR-001, COR-053). The
 * portal (E3) and the kiosk board mount it; it is self-contained and reads through
 * `useWeatherSummary`.
 *
 *   <WeatherWidgetTile />                        forecast tile or warning tile, with links
 *   <WeatherWidgetTile zone="harbor-point" />    one zone (default zone when omitted)
 *   <WeatherWidgetTile size="display" />         1920x1080 kiosk: no links, nothing focusable,
 *                                                no live region (the shell alert bar announces)
 *
 * TWO FACES. `top === null`: zone, current temperature, condition (icon AND text) and "No active
 * alerts for {zone}" (never read as covering another zone the bar may be lit for). Otherwise the
 * warning tile: `SeverityChip` (icon, word, hue), the headline VERBATIM and the alert count in
 * words. The count includes pending products (story 03 D-03-12), so it says "in effect or
 * pending", never "active". A pending `top` also shows the site panel's "PENDING" with its clock
 * icon; there is no countdown (`top` carries no effective time).
 *
 * FAIL CLOSED. No content renders unless the summary is confirmed and well formed (see the hook):
 * no spinner, no error box. `standard` only: once shown, an empty live region stays while the tile
 * re-reads or after a failed read, so the replacement content is announced.
 *
 * STYLE. Skin custom properties with Weather Desk token values as fallbacks, so it works inside
 * any participant skin scope. No COBRA, no MUI, FontAwesome only. World: participant.
 */

import { faClock } from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { SeverityChip } from '../components/product'
import { ConditionIcon } from '../components/site/ConditionIcon'
import type { WeatherSummaryDto } from '../contract'
import {
  useWeatherSummary,
  type UseWeatherSummaryOptions,
  type UseWeatherSummaryResult,
} from '../hooks/useWeatherSummary'
import { weatherZonePath } from '../routes/paths'
import { WEATHER_WIDGET_TEST_IDS as IDS } from './testIds'
import styles from './WeatherWidgetTile.module.css'

export type WeatherWidgetTileSize = 'standard' | 'display'

export interface WeatherWidgetTileProps {
  /** A zone slug; omit for the exercise's default zone. */
  readonly zone?: string
  /** `standard` (default) in the portal; `display` on the kiosk board. */
  readonly size?: WeatherWidgetTileSize
  /**
   * Told the summary status on mount and on each change, so a host can hide its frame without a
   * second hook instance. Keep the tile mounted while hiding: unmounted, it reports nothing.
   * `zoneSlug` is the zone the tile is showing (set only while `ready`), so a host can link to
   * the same zone page.
   */
  readonly onStatus?: (status: UseWeatherSummaryResult['status'], zoneSlug?: string) => void
  /** Stream controls for tests. */
  readonly stream?: UseWeatherSummaryOptions['stream']
}

function alertCountText(count: number): string {
  return `${count} ${count === 1 ? 'alert' : 'alerts'} in effect or pending`
}

function ForecastFace({ summary, linked }: { summary: WeatherSummaryDto; linked: boolean }) {
  const { zone, conditions } = summary
  return (
    <div data-testid={IDS.forecast}>
      <p className={styles.zone} data-testid={IDS.zone}>{zone.name}</p>
      {conditions === null ? (
        <p className={styles.line}>No current conditions available</p>
      ) : (
        <div className={styles.conditions}>
          <span className={styles.temp} data-testid={IDS.temperature}>
            {conditions.tempF}&deg;F
          </span>
          <ConditionIcon
            code={conditions.conditionCode}
            text={conditions.condition}
            className={styles.condition}
          />
        </div>
      )}
      <p className={styles.line} data-testid={IDS.noAlerts}>No active alerts for {zone.name}</p>
      {/* The zone's own path: `/weather` opens the remembered zone, which may be another. */}
      {linked && (
        <Link to={weatherZonePath(zone.slug)} className={styles.link} data-testid={IDS.link}>
          Weather for {zone.name}
        </Link>
      )}
    </div>
  )
}

function WarningFace({ summary, linked }: {
  summary: WeatherSummaryDto & { top: NonNullable<WeatherSummaryDto['top']> }
  linked: boolean
}) {
  const { zone, top, activeAlertCount } = summary
  return (
    <div data-testid={IDS.warning}>
      <p className={styles.zone} data-testid={IDS.zone}>{zone.name}</p>
      <SeverityChip productType={top.productType} className={styles.chip} />
      <p className={styles.headline}>
        {linked ? (
          <Link to={top.permalink} className={styles.link} data-testid={IDS.headline}>
            {top.headline}
          </Link>
        ) : (
          <span data-testid={IDS.headline}>{top.headline}</span>
        )}
      </p>
      {top.state === 'pending' && (
        <p className={styles.state} data-testid={IDS.pending}>
          <FontAwesomeIcon icon={faClock} aria-hidden="true" />
          <span>PENDING</span>
        </p>
      )}
      <p className={styles.line} data-testid={IDS.count}>{alertCountText(activeAlertCount)}</p>
    </div>
  )
}

export function WeatherWidgetTile({
  zone,
  size = 'standard',
  onStatus,
  stream,
}: WeatherWidgetTileProps) {
  const { status, summary } = useWeatherSummary(zone, { stream })
  // Held in a ref so an inline callback is told of CHANGES only, not of every render.
  const onStatusRef = useRef(onStatus)
  useEffect(() => {
    onStatusRef.current = onStatus
  })
  const zoneSlug = summary?.zone.slug
  useEffect(() => {
    onStatusRef.current?.(status, zoneSlug)
  }, [status, zoneSlug])
  const standard = size === 'standard'
  const [shown, setShown] = useState(false)
  if (status === 'ready' && !shown) setShown(true)

  // Once content has been shown, a re-read or a failed one leaves the empty region in place, so
  // what comes back is inserted into an existing live region and announced.
  const keepRegion = standard && shown && (status === 'loading' || status === 'error')
  if (summary === undefined && !keepRegion) return null

  const top = summary?.top
  return (
    <div
      className={[styles.tile, standard ? styles.standard : styles.display, summary ? '' : styles.blank]
        .filter(Boolean)
        .join(' ')}
      data-testid={IDS.tile}
      data-size={size}
      aria-live={standard ? 'polite' : undefined}
      aria-atomic={standard ? true : undefined}
    >
      {summary !== undefined && (top
        ? <WarningFace summary={{ ...summary, top }} linked={standard} />
        : <ForecastFace summary={summary} linked={standard} />)}
    </div>
  )
}

/**
 * features/weather/pages/WeatherHomePage.tsx
 * ---------------------------------------------------------------------------
 * The Weather Desk's front door (weather-source story 08, #759; WX-001/003/004/011, D4-009/010,
 * COR-053). PRESENTATION of one resolved site read: it takes the `WeatherSiteDto` as a prop and
 * fetches nothing (`WeatherSiteSlot` + `useWeatherSiteLive` own data, the page seam and the
 * stream), so it renders on fixtures too.
 *
 * ANATOMY (product-owner decision 2026-12-15, differs from the D4 mockup so reading, keyboard and
 * visual order agree): the page heading, the zone selector (only with more than one zone), then
 * `WeatherSiteLayout` with the ACTIVE-ALERTS panel FIRST in the DOM (the left column from 900 px),
 * then current conditions and the forecast. Mobile reads top to bottom in the same order.
 *
 * TIME. Every instant is a `ScenarioDateline` (scenario time, exercise zone). Product states are
 * recomputed from ONE scenario-now snapshot per render (`useScenarioTime`), so a watch that
 * expires flips to EXPIRED with no refetch; with no scenario time known (`nowScenarioTime` null,
 * D-03-3) the server's states stand and the wall clock is never consulted.
 *
 * LIVE. New alerts are announced once, politely, by the one `LiveRegionAnnouncer` ("1 new
 * alert"); the shell's alert bar keeps the assertive emergency announcements.
 *
 * TELEMETRY. None yet: the F15 `article_view` is keyed by a content id and the site DTO carries no
 * forecast id (a permalink-keyed view would double-count against story 09 and miss its joins).
 * FOLLOW-UP: add the forecast `id` to the site DTO so this page can emit `article_view` for it.
 *
 * World: participant. No COBRA, no MUI.
 */

import { useContext, useEffect, useRef } from 'react'
import { scenarioNow as readScenarioNow, useScenarioTime } from '@/core/clock'
import { isWallMirroringExerciseClock } from '@/core/clock/exerciseClock'
import { useExerciseContext } from '@/core/exerciseContext'
import { LiveRegionAnnouncer } from '@/features/channels/primitives'
import { SkinContext } from '@/features/channels/skin/skinContext'
import type { WeatherSiteDto } from '@/features/weather/contract'
import { AlertsPanel } from '../components/site/AlertsPanel'
import { groupAlerts } from '../components/site/alertsModel'
import { CurrentConditions } from '../components/site/CurrentConditions'
import { ForecastPeriods } from '../components/site/ForecastPeriods'
import { useForecastEvolution } from '../components/site/useForecastEvolution'
import { useNewAlertArrivals } from '../components/site/useNewAlertArrivals'
import { ZoneSelector } from '../components/site/ZoneSelector'
import styles from '../components/site/site.module.css'
import layoutStyles from '../layout/layout.module.css'
import { WeatherSiteLayout } from '../layout/WeatherSiteLayout'

export interface WeatherHomePageProps {
  readonly site: WeatherSiteDto
  /** Called with a zone slug when the reader picks one (the slot navigates and remembers it). */
  readonly onSelectZone: (slug: string) => void
  /**
   * Move focus to the heading once, on mount: set after the reader changed zone, so a keyboard
   * user lands on the new zone's page instead of on a control that was just replaced.
   */
  readonly focusHeading?: boolean
  /** Called once after `focusHeading` took effect, so the caller can consume the one-shot flag. */
  readonly onHeadingFocused?: () => void
}

const ALERT_NOUN = { one: 'alert', other: 'alerts' } as const

export function WeatherHomePage({
  site,
  onSelectZone,
  focusHeading = false,
  onHeadingFocused,
}: WeatherHomePageProps) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!focusHeading) return
    headingRef.current?.focus({ preventScroll: true })
    onHeadingFocused?.()
  }, [focusHeading, onHeadingFocused])
  // "Show" on the zone already shown: no navigation (no duplicate history entry); say so by
  // moving focus to the heading, whose text names the zone.
  const selectZone = (slug: string): void => {
    if (slug === site.zone.slug) headingRef.current?.focus({ preventScroll: true })
    else onSelectZone(slug)
  }
  const { timeZone } = useExerciseContext()
  // `useScenarioTime` is the re-render trigger (clock change + 30 s tick); the instant itself is
  // read fresh below, because its snapshot may predate a clock that synced after mount.
  useScenarioTime(timeZone)
  // CR-001 (COR-053): window states are recomputed ONLY under a real scenario clock. A clock that
  // mirrors wall time (not started, first read not landed, /clock failing, mock mode) is not
  // scenario time: using it would expire or defer every product by the wall date. Then, and
  // when the server knows no scenario time (D-03-3), the server's states stand exactly.
  const scenarioNow =
    site.nowScenarioTime === null || isWallMirroringExerciseClock() ? null : readScenarioNow()
  const format = useContext(SkinContext)?.tokens.dateline.format ?? null
  const zoneName = site.zone.name

  const groups = groupAlerts(site.products, scenarioNow)
  const arrivals = useNewAlertArrivals(groups.current.map(entry => entry.source.summary.id))
  const earlier = useForecastEvolution(site.forecast)

  return (
    <div data-testid="weather-home" data-zone={site.zone.slug}>
      <h1 ref={headingRef} tabIndex={-1} className={layoutStyles.pageHeading}>
        Weather for {zoneName}
      </h1>
      <LiveRegionAnnouncer arrivals={arrivals} noun={ALERT_NOUN} />
      <ZoneSelector zones={site.zones} selectedSlug={site.zone.slug} onSelect={selectZone} />
      <WeatherSiteLayout
        rail={(
          <AlertsPanel
            products={site.products}
            zoneName={zoneName}
            scenarioNow={scenarioNow}
            format={format}
          />
        )}
        main={(
          <>
            {site.conditions === null ? (
              <section className={styles.panel} aria-label={`Current conditions for ${zoneName}`}>
                <p className={styles.subtle}>No current conditions are available for {zoneName}.</p>
              </section>
            ) : (
              <CurrentConditions conditions={site.conditions} zoneName={zoneName} format={format} />
            )}
            {site.forecast === null ? (
              <section className={styles.panel} aria-label={`Forecast for ${zoneName}`}>
                <p className={styles.subtle}>No forecast has been issued for {zoneName}.</p>
              </section>
            ) : (
              <ForecastPeriods
                zoneName={zoneName}
                issuedScenarioTime={site.forecast.issuedScenarioTime}
                permalink={site.forecast.permalink}
                periods={site.forecast.periods}
                discussion={site.forecast.discussion}
                uncertaintyNote={site.forecast.uncertaintyNote}
                earlier={earlier}
                format={format}
              />
            )}
          </>
        )}
      />
    </div>
  )
}

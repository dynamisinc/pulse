/**
 * features/weather/components/site/AlertsPanel.tsx
 * ---------------------------------------------------------------------------
 * The active-alerts panel (weather-source story 08, #759; WX-001, D4-009, D4-010, NFR-001,
 * COR-053). FIRST in the DOM and the left column from 900 px (product-owner decision 2026-12-15).
 *
 * Each current alert shows the `SeverityChip` (icon + word + hue), the headline VERBATIM as a link
 * to its permalink (the same string as the alert bar and the post), Effective / Expires through
 * `ProductTimes` (scenario time), and its state as icon + word. Warnings sort before watches
 * before advisories (`alertsModel`). Nothing in force is an explicit "No active alerts for {zone}"
 * line, never an empty box. Cancel notices, superseded, expired and cancelled products are never
 * shown as active: they sit under "Recent and ended" with their state word (REPLACED / EXPIRED /
 * CANCELLED), at most 10. State is recomputed from the `scenarioNow` the page passes, so a watch
 * that expires flips to EXPIRED on the next tick with no refetch.
 *
 * Headlines are plain text nodes (the server cleans them); never HTML.
 *
 * World: participant. CSS Module over skin variables; no COBRA, no MUI.
 */

import {
  faBan,
  faCircleCheck,
  faClock,
  faHourglassEnd,
  faRepeat,
} from '@fortawesome/free-solid-svg-icons'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { Link } from 'react-router-dom'
import { ProductTimes, SeverityChip } from '../product'
import {
  groupAlerts,
  type AlertDisplayState,
  type AlertEntry,
  type AlertSource,
} from './alertsModel'
import styles from './site.module.css'

interface StatePresentation { readonly label: string; readonly icon: IconDefinition }

const STATE_PRESENTATION: Readonly<Record<AlertDisplayState, StatePresentation>> = {
  pending: { label: 'PENDING', icon: faClock },
  active: { label: 'IN EFFECT', icon: faCircleCheck },
  expired: { label: 'EXPIRED', icon: faHourglassEnd },
  cancelled: { label: 'CANCELLED', icon: faBan },
  replaced: { label: 'REPLACED BY A NEWER PRODUCT', icon: faRepeat },
  notice: { label: 'CANCELLATION NOTICE', icon: faBan },
}

export interface AlertsPanelProps<T extends AlertSource = AlertSource> {
  readonly products: readonly T[]
  readonly zoneName: string
  /** The page's one scenario "now" snapshot; null when the clock has no scenario instant. */
  readonly scenarioNow: Date | null
  readonly format?: string | null
}

function AlertRow<T extends AlertSource>({
  entry,
  format,
}: {
  readonly entry: AlertEntry<T>
  readonly format?: string | null
}) {
  const { summary } = entry.source
  const state = STATE_PRESENTATION[entry.displayState]
  // Heading order: current alerts sit directly under the panel's h2; the ended group adds an h3.
  const Heading = entry.current ? 'h3' : 'h4'
  return (
    <li
      className={[styles.alert, entry.current ? '' : styles.alertHistoric].filter(Boolean).join(' ')}
      data-testid="weather-alert"
      data-alert-state={entry.displayState}
    >
      <div>
        <SeverityChip productType={summary.payload.productType} />
      </div>
      <Heading className={styles.alertHeadline}>
        <Link to={summary.permalink} className={styles.link} data-testid="weather-alert-link">
          {summary.headline}
        </Link>
      </Heading>
      <ProductTimes
        effectiveScenarioTime={summary.payload.effectiveScenarioTime}
        expiresScenarioTime={summary.payload.expiresScenarioTime}
        format={format}
      />
      <span className={styles.alertState} data-testid="weather-alert-state">
        <FontAwesomeIcon icon={state.icon} aria-hidden="true" />
        <span>{state.label}</span>
      </span>
    </li>
  )
}

export function AlertsPanel<T extends AlertSource>({
  products,
  zoneName,
  scenarioNow,
  format,
}: AlertsPanelProps<T>) {
  const { current, historic } = groupAlerts(products, scenarioNow)
  const headingId = 'weather-alerts-heading'
  return (
    <section className={styles.panel} aria-labelledby={headingId} data-testid="weather-alerts-panel">
      <h2 id={headingId} className={styles.panelHeading}>Active alerts for {zoneName}</h2>
      {current.length === 0 ? (
        <p className={styles.emptyAlerts} data-testid="weather-no-alerts">
          <FontAwesomeIcon icon={faCircleCheck} aria-hidden="true" />
          <span>No active alerts for {zoneName}</span>
        </p>
      ) : (
        <ul className={styles.alertList} data-testid="weather-alert-list">
          {current.map(entry => (
            <AlertRow key={entry.source.summary.id} entry={entry} format={format} />
          ))}
        </ul>
      )}
      {historic.length > 0 && (
        <>
          <h3 className={styles.historicHeading}>Recent and ended</h3>
          <ul className={styles.alertList} data-testid="weather-alert-history">
            {historic.map(entry => (
              <AlertRow key={entry.source.summary.id} entry={entry} format={format} />
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

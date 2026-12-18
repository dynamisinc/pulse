/**
 * features/weather/components/site/ForecastPeriods.tsx
 * ---------------------------------------------------------------------------
 * The forecast panel (weather-source story 08, #759; WX-001, WX-003, COR-053): the period list
 * (label, hi/lo or single temperature, condition icon AND text, precipitation %, wind, detail),
 * "Issued {scenario time}" with a link to the forecast's permalink, an optional discussion and
 * uncertainty note, and the unobtrusive "Updated {scenario time}" line when this forecast
 * replaced one the reader was shown (the earlier one stays reachable through its permalink: the
 * model never hides that the outlook changed). All instants go through `ScenarioDateline`.
 * Discussion and uncertainty text are plain strings (the server cleans them) rendered as text
 * nodes, never HTML.
 *
 * World: participant. CSS Module over skin variables; no COBRA, no MUI.
 */

import { Link } from 'react-router-dom'
import { ScenarioDateline } from '@/features/channels/primitives'
import type { ForecastPeriod } from '@/features/weather/contract'
import { ConditionIcon } from './ConditionIcon'
import { periodTemperature } from './forecastModel'
import styles from './site.module.css'

/** What the page knows of the forecast this one replaced (it was shown earlier this visit). */
export interface EarlierForecast {
  readonly permalink: string
  readonly issuedScenarioTime: string
}

export interface ForecastPeriodsProps {
  readonly zoneName: string
  readonly issuedScenarioTime: string
  readonly permalink: string
  readonly periods: readonly ForecastPeriod[]
  readonly discussion?: string | null
  readonly uncertaintyNote?: string | null
  /** Set when a newer forecast replaced an earlier one the reader had been shown. */
  readonly earlier?: EarlierForecast | null
  readonly format?: string | null
}

export function ForecastPeriods({
  zoneName,
  issuedScenarioTime,
  permalink,
  periods,
  discussion,
  uncertaintyNote,
  earlier,
  format,
}: ForecastPeriodsProps) {
  const headingId = 'weather-forecast-heading'
  return (
    <section className={styles.panel} aria-labelledby={headingId} data-testid="weather-forecast">
      <h2 id={headingId} className={styles.panelHeading}>Forecast for {zoneName}</h2>
      <p className={styles.issued}>
        <span>
          Issued <ScenarioDateline scenarioTime={issuedScenarioTime} format={format} />
        </span>
        <Link to={permalink} className={styles.link} data-testid="weather-forecast-permalink">
          Full forecast
        </Link>
      </p>
      {earlier && (
        <p className={styles.updatedLine} data-testid="weather-forecast-updated">
          <span>
            Updated <ScenarioDateline scenarioTime={issuedScenarioTime} format={format} />
          </span>
          <Link to={earlier.permalink} className={styles.link} data-testid="weather-forecast-earlier">
            Earlier forecast (issued{' '}
            <ScenarioDateline scenarioTime={earlier.issuedScenarioTime} format={format} />)
          </Link>
        </p>
      )}
      <ol className={styles.periods} data-testid="weather-forecast-periods">
        {periods.map((period, index) => (
          // The label is not unique by contract; the order is the identity.
          <li key={`${index}-${period.label}`} className={styles.period} data-testid="weather-forecast-period">
            <h3 className={styles.periodLabel}>{period.label}</h3>
            <div>
              <div className={styles.periodFacts}>
                <strong>{periodTemperature(period)}</strong>
                <ConditionIcon code={period.conditionCode} text={period.condition} />
                <span>Precipitation {period.precipPct}%</span>
                {period.windText !== '' && <span>Wind {period.windText}</span>}
              </div>
              {period.detail !== '' && <p className={styles.periodDetail}>{period.detail}</p>}
            </div>
          </li>
        ))}
      </ol>
      {discussion && <p className={styles.discussion}>{discussion}</p>}
      {uncertaintyNote && <p className={styles.discussion}>{uncertaintyNote}</p>}
    </section>
  )
}

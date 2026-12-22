/**
 * features/weather/components/site/CurrentConditions.tsx
 * ---------------------------------------------------------------------------
 * The "Current conditions" panel (weather-source story 08, #759; WX-001, COR-053): temperature,
 * condition (icon AND text), wind, humidity and "Observed {scenario time}". The instant goes
 * through `ScenarioDateline`, so it is scenario time in the exercise zone and never wall-clock.
 * Data in, no fetching.
 *
 * World: participant. CSS Module over skin variables; no COBRA, no MUI.
 */

import { ScenarioDateline } from '@/features/channels/primitives'
import type { ForecastCurrent } from '@/features/weather/contract'
import { ConditionIcon } from './ConditionIcon'
import styles from './site.module.css'

export interface CurrentConditionsProps {
  readonly conditions: ForecastCurrent
  readonly zoneName: string
  /** The skin's `dateline.format` name (F14 registry). */
  readonly format?: string | null
}

export function CurrentConditions({ conditions, zoneName, format }: CurrentConditionsProps) {
  const headingId = 'weather-conditions-heading'
  return (
    <section className={styles.panel} aria-labelledby={headingId} data-testid="weather-current-conditions">
      <h2 id={headingId} className={styles.panelHeading}>Current conditions for {zoneName}</h2>
      <dl className={styles.conditionsGrid}>
        <div>
          <dt>Temperature</dt>
          <dd className={styles.temp}>{conditions.tempF}&deg;F</dd>
        </div>
        <div>
          <dt>Conditions</dt>
          <dd>
            <ConditionIcon code={conditions.conditionCode} text={conditions.condition} />
          </dd>
        </div>
        <div>
          <dt>Wind</dt>
          <dd>{conditions.windDir} {conditions.windMph} mph</dd>
        </div>
        <div>
          <dt>Humidity</dt>
          <dd>{conditions.humidityPct}%</dd>
        </div>
      </dl>
      <p className={styles.observed}>
        Observed <ScenarioDateline scenarioTime={conditions.observedScenarioTime} format={format} />
      </p>
    </section>
  )
}

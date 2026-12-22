/**
 * features/weather/pages/ForecastPermalinkPage.tsx
 * ---------------------------------------------------------------------------
 * The FORECAST permalink, `/weather/:outletSlug/:contentSlug` for a `forecast` (weather-source
 * story 09, #760; WX-003, WX-022, COR-053). PRESENTATION of one published, guarded forecast: it
 * fetches nothing. It is the forecast AS ISSUED: an older forecast stays reachable at its own
 * permalink, and the page never claims to be current: "Issued {scenario time}" says when, and a
 * "Current forecast" link goes to `/weather/zones/:zoneSlug`, which always shows the newest.
 *
 * ANATOMY: `h1` (the forecast's headline), "Issued {time}" + "Current forecast" link, the
 * conditions snapshot taken at issue (icon + text, "Observed {time}"), the periods (hi/lo or single
 * temperature, condition icon AND text, precipitation, wind, detail), the forecaster's discussion
 * and the uncertainty note when set. Discussion and uncertainty are plain text nodes (the server
 * cleans them), never HTML. A forecast has no state banner: it carries no effective / expiry.
 *
 * TELEMETRY: `article_view` with `payload.kind: forecast` (no `productType`), keyed by the real
 * content id, once per session + item, plus a best-effort `content_dwell`.
 *
 * It reuses story 08's period and condition atoms and stylesheet (`components/site`), so the home
 * and the permalink read the same.
 *
 * World: participant. No COBRA, no MUI.
 */

import { useContext } from 'react'
import { Link } from 'react-router-dom'
import { useContentViewTelemetry } from '@/features/channels/data'
import { ScenarioDateline } from '@/features/channels/primitives'
import { SkinContext } from '@/features/channels/skin/skinContext'
import type { ForecastDto, WeatherZoneDto } from '@/features/weather/contract'
import { ConditionIcon } from '../components/site/ConditionIcon'
import { periodTemperature } from '../components/site/forecastModel'
import siteStyles from '../components/site/site.module.css'
import { weatherZonePath } from '../routes/paths'
import { zoneNamesFor } from './productPageModel'
import styles from './productPage.module.css'

export interface ForecastPermalinkPageProps {
  readonly forecast: ForecastDto
  /** The zones list (names), or undefined while it is unavailable. */
  readonly zones: readonly WeatherZoneDto[] | undefined
}

export function ForecastPermalinkPage({ forecast, zones }: ForecastPermalinkPageProps) {
  // Identity only is read; see `ProductPage` for why the payload is spread.
  useContentViewTelemetry({ ...forecast, payload: { ...forecast.payload } })
  const format = useContext(SkinContext)?.tokens.dateline.format ?? null
  const { payload } = forecast
  const zoneName = zoneNamesFor([payload.zoneSlug], zones)[0] ?? payload.zoneSlug
  const { current } = payload

  return (
    <article className={styles.page} data-testid="weather-forecast-page" data-zone={payload.zoneSlug}>
      <header className={styles.head}>
        <h1 className={styles.headline}>{forecast.headline}</h1>
        <p className={styles.issuedLine}>
          <span>
            Issued{' '}
            <ScenarioDateline scenarioTime={forecast.publishedScenarioTime} format={format} />
          </span>
          <Link
            to={weatherZonePath(payload.zoneSlug)}
            className={styles.link}
            data-testid="weather-current-forecast-link"
          >
            Current forecast
          </Link>
        </p>
      </header>

      <section
        className={siteStyles.panel}
        aria-labelledby="weather-forecast-conditions"
        data-testid="weather-forecast-conditions"
      >
        <h2 id="weather-forecast-conditions" className={siteStyles.panelHeading}>
          Conditions for {zoneName} when issued
        </h2>
        <dl className={siteStyles.conditionsGrid}>
          <div>
            <dt>Temperature</dt>
            <dd className={siteStyles.temp}>{current.tempF}&deg;F</dd>
          </div>
          <div>
            <dt>Conditions</dt>
            <dd><ConditionIcon code={current.conditionCode} text={current.condition} /></dd>
          </div>
          <div>
            <dt>Wind</dt>
            <dd>{current.windDir} {current.windMph} mph</dd>
          </div>
          <div>
            <dt>Humidity</dt>
            <dd>{current.humidityPct}%</dd>
          </div>
        </dl>
        <p className={siteStyles.observed}>
          Observed <ScenarioDateline scenarioTime={current.observedScenarioTime} format={format} />
        </p>
      </section>

      <section
        className={siteStyles.panel}
        aria-labelledby="weather-forecast-periods"
        data-testid="weather-forecast-page-periods"
      >
        <h2 id="weather-forecast-periods" className={siteStyles.panelHeading}>Forecast for {zoneName}</h2>
        <ol className={siteStyles.periods}>
          {payload.periods.map((period, index) => (
            // The label is not unique by contract; the order is the identity.
            <li key={`${index}-${period.label}`} className={siteStyles.period} data-testid="weather-forecast-period">
              <h3 className={siteStyles.periodLabel}>{period.label}</h3>
              <div>
                <div className={siteStyles.periodFacts}>
                  <strong>{periodTemperature(period)}</strong>
                  <ConditionIcon code={period.conditionCode} text={period.condition} />
                  <span>Precipitation {period.precipPct}%</span>
                  {period.windText !== '' && <span>Wind {period.windText}</span>}
                </div>
                {period.detail !== '' && <p className={siteStyles.periodDetail}>{period.detail}</p>}
              </div>
            </li>
          ))}
        </ol>
      </section>

      {payload.discussion !== null && payload.discussion.trim() !== '' && (
        <section className={siteStyles.panel} aria-labelledby="weather-forecast-discussion">
          <h2 id="weather-forecast-discussion" className={siteStyles.panelHeading}>Forecast discussion</h2>
          <p className={styles.discussion}>{payload.discussion}</p>
        </section>
      )}

      {payload.uncertaintyNote !== null && payload.uncertaintyNote.trim() !== '' && (
        <section className={siteStyles.panel} aria-labelledby="weather-forecast-uncertainty">
          <h2 id="weather-forecast-uncertainty" className={siteStyles.panelHeading}>Uncertainty</h2>
          <p className={styles.discussion}>{payload.uncertaintyNote}</p>
        </section>
      )}
    </article>
  )
}

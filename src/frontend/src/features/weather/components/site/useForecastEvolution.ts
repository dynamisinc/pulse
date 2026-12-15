/**
 * features/weather/components/site/useForecastEvolution.ts
 * ---------------------------------------------------------------------------
 * Remembers the forecast the reader was shown, so a replacement is never silent (weather-source
 * story 08, #759; WX-003: "the model never hides that the outlook changed"). The site read
 * returns only the CURRENT forecast, so the earlier one is known only if this page showed it:
 * when the forecast's permalink changes to a LATER one while the page is open, the previous one is
 * returned as
 * `earlier`, and the forecast panel adds "Updated {time}" and a link to it. A forecast the page
 * never saw replaced cannot be claimed (no data); the earlier forecast stays reachable at its own
 * permalink regardless. Per page instance: the slot is keyed by exercise and zone.
 *
 * World: participant. No UI.
 */

import { useState } from 'react'
import type { EarlierForecast } from './ForecastPeriods'

interface ForecastIdentity {
  readonly permalink: string
  readonly issuedScenarioTime: string
}

interface Memory {
  readonly shown: ForecastIdentity | null
  readonly earlier: EarlierForecast | null
}

export function useForecastEvolution(forecast: ForecastIdentity | null): EarlierForecast | null {
  const [memory, setMemory] = useState<Memory>(() => ({
    shown: forecast === null
      ? null
      : { permalink: forecast.permalink, issuedScenarioTime: forecast.issuedScenarioTime },
    earlier: null,
  }))
  if (forecast !== null && memory.shown?.permalink !== forecast.permalink) {
    // Adjust state while rendering (idempotent: the next pass sees the same permalink).
    // `earlier` only when the new forecast is STRICTLY later, as instants (two wire formats,
    // D-03-5). A retraction fall-back or a backward jump shows an EARLIER forecast: no "Updated"
    // claim, and no link to a forecast the server hides on purpose.
    const later = memory.shown !== null
      && Date.parse(forecast.issuedScenarioTime) > Date.parse(memory.shown.issuedScenarioTime)
    setMemory({
      shown: { permalink: forecast.permalink, issuedScenarioTime: forecast.issuedScenarioTime },
      earlier: later ? memory.shown : null,
    })
  }
  return memory.earlier
}

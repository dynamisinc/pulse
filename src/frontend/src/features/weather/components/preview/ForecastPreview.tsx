/**
 * features/weather/components/preview/ForecastPreview.tsx
 * ---------------------------------------------------------------------------
 * The PARTICIPANT-world half of the forecast editor's live preview (weather-source story 11). It
 * renders the site's own `CurrentConditions` and `ForecastPeriods` (story 08, read only: this file
 * edits neither) inside the outlet's skin scope, from the draft as it stands. Only the parts that
 * already satisfy the contract guards are drawn, so a half-typed period never half-renders; the
 * rest is a calm hint.
 *
 * `ForecastPeriods` renders a permalink `Link`, which needs a router. The staff
 * console already runs
 * under one (a second `<Router>` throws), so the preview wraps in an in-memory router ONLY when
 * there is none (`useInRouterContext`); inside the console the staff frame cancels link clicks, and
 * with the in-memory router a click cannot move anything. The "issued"
 * instant is supplied by the caller (the staff side reads the scenario clock); this file reads no
 * clock of its own (COR-053).
 *
 * World: participant. CSS Module over skin variables; no COBRA, no MUI, no wall clock.
 */

import type { ReactNode } from 'react'
import { MemoryRouter, useInRouterContext } from 'react-router-dom'
import { OutletSkinScope } from '@/features/channels/skin'
import type { OutletDto } from '@/features/channels/contract'
import {
  isForecastCurrent,
  isForecastPeriod,
  type ForecastPayload,
} from '@/features/weather/contract'
import { CurrentConditions } from '../site/CurrentConditions'
import { ForecastPeriods } from '../site/ForecastPeriods'
import styles from './preview.module.css'

export interface ForecastPreviewProps {
  readonly outlet: Pick<OutletDto, 'slug' | 'skinKey' | 'skinOverrides'>
  readonly zoneName: string
  /** The draft payload, as the editor writes it (read defensively; nothing here trusts it). */
  readonly payload: Partial<Record<keyof ForecastPayload, unknown>>
  /** Where the forecast's "issued" line points; the real permalink exists only once published. */
  readonly issuedScenarioTime: string
}

/** A router for the period links, only when the caller is not already inside one. */
function EnsureRouter({ children }: { readonly children: ReactNode }) {
  const inRouter = useInRouterContext()
  return inRouter ? <>{children}</> : <MemoryRouter>{children}</MemoryRouter>
}

export function ForecastPreview(props: ForecastPreviewProps) {
  const { outlet, zoneName, payload, issuedScenarioTime } = props
  const current = isForecastCurrent(payload.current) ? payload.current : null
  const periods = Array.isArray(payload.periods) ? payload.periods.filter(isForecastPeriod) : []
  const discussion = typeof payload.discussion === 'string' ? payload.discussion : null
  const uncertainty = typeof payload.uncertaintyNote === 'string' ? payload.uncertaintyNote : null
  return (
    <OutletSkinScope outlet={outlet}>
      <article className={styles.stage} data-testid="weather-preview-forecast">
        {current !== null
          ? <CurrentConditions conditions={current} zoneName={zoneName} />
          : (
            <p className={styles.hint} data-testid="weather-preview-no-conditions">
              Complete the current conditions to see them here.
            </p>
          )}
        {periods.length > 0
          ? (
            <EnsureRouter>
              <ForecastPeriods
                zoneName={zoneName}
                issuedScenarioTime={issuedScenarioTime}
                permalink="/weather"
                periods={periods}
                discussion={discussion}
                uncertaintyNote={uncertainty}
              />
            </EnsureRouter>
          )
          : (
            <p className={styles.hint} data-testid="weather-preview-no-periods">
              Complete a period to see the forecast here.
            </p>
          )}
      </article>
    </OutletSkinScope>
  )
}

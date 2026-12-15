/**
 * features/weather/components/site/alertsModel.ts
 * ---------------------------------------------------------------------------
 * The alerts panel's pure model (weather-source story 08, #759; WX-001, D4-010, COR-053). It
 * mirrors "Rules the client mirrors" in story 03 exactly; nothing here reads a clock (the caller
 * passes `scenarioNow`) and nothing re-derives supersession.
 *
 *   1. `supersededBy != null` is STICKY: never in force, whatever its window says (the superseder
 *      may sit in another zone or outside the list, so the client cannot rediscover it).
 *   2. `state == "cancelled"` is STICKY: never recomputed from the window.
 *   3. `payload.action == "cancel"` is a NOTICE: never an active alert, never counted (it is shown
 *      as "cancellation notice", not as in effect).
 *   4. Otherwise `pending` / `active` / `expired` are RECOMPUTED from the effective / expires
 *      instants against `scenarioNow`, as instants (the two wire formats differ: never compare
 *      strings). With no scenario now (the clock has never started) the server's state stands.
 *   5. CURRENT = in force (rules 1 + 3) and pending or active; sorted warning, watch, advisory,
 *      then newest publish instant. HISTORIC = everything else, newest first, at most 10.
 *
 * The input type is structural (`AlertSource`), so the story 03 `SiteProductDto` satisfies it
 * without this file importing the site contract.
 *
 * World: participant. No React, no MUI.
 */

import type { WeatherProductProjection, WeatherProductState } from '@/features/weather/contract'

/** The most historic rows listed (story 03: "at most 10"). */
export const MAX_HISTORIC_ALERTS = 10

/** What the model reads from a site product row (a `SiteProductDto` satisfies it). */
export interface AlertSource {
  readonly summary: {
    readonly id: string
    readonly permalink: string
    readonly headline: string
    readonly publishedScenarioTime: string
    readonly payload: Pick<
      WeatherProductProjection,
      'productType' | 'action' | 'effectiveScenarioTime' | 'expiresScenarioTime'
    >
  }
  readonly state: WeatherProductState
  readonly supersededBy: { readonly permalink: string; readonly action: string } | null
}

/**
 * The state a row is shown in: the four product states, REPLACED for a superseded one, or NOTICE
 * for a `cancel` product (a notice that something ended, never itself an alert in force).
 */
export type AlertDisplayState = WeatherProductState | 'replaced' | 'notice'

export interface AlertEntry<T extends AlertSource = AlertSource> {
  readonly source: T
  /** What the row says it is, after the sticky rules and the recompute. */
  readonly displayState: AlertDisplayState
  /** In force and pending or active. */
  readonly current: boolean
}

export interface AlertGroups<T extends AlertSource = AlertSource> {
  readonly current: readonly AlertEntry<T>[]
  readonly historic: readonly AlertEntry<T>[]
}

const SEVERITY_ORDER: Readonly<Record<string, number>> = { warning: 0, watch: 1, advisory: 2 }

function instant(value: string): number {
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? 0 : parsed
}

/** One row's display state at `scenarioNow` (null: the clock has no scenario instant). */
export function alertDisplayState(
  source: AlertSource,
  scenarioNow: Date | null,
): AlertDisplayState {
  // Both are sticky; a cancelled target also carries the cancel as its `supersededBy`, and the
  // more specific word wins.
  if (source.state === 'cancelled') return 'cancelled'
  if (source.supersededBy !== null) return 'replaced'
  if (source.summary.payload.action === 'cancel') return 'notice'
  if (scenarioNow === null) return source.state
  const now = scenarioNow.getTime()
  const { effectiveScenarioTime, expiresScenarioTime } = source.summary.payload
  if (now < Date.parse(effectiveScenarioTime)) return 'pending'
  return now >= Date.parse(expiresScenarioTime) ? 'expired' : 'active'
}

/** Splits the rows into the current group and the historic group (rule 5). */
export function groupAlerts<T extends AlertSource>(
  rows: readonly T[],
  scenarioNow: Date | null,
): AlertGroups<T> {
  const entries: AlertEntry<T>[] = rows.map(source => {
    const displayState = alertDisplayState(source, scenarioNow)
    const current = (displayState === 'pending' || displayState === 'active')
    return { source, displayState, current }
  })
  const byNewest = (a: AlertEntry<T>, b: AlertEntry<T>): number =>
    instant(b.source.summary.publishedScenarioTime)
    - instant(a.source.summary.publishedScenarioTime)
  const current = entries
    .filter(entry => entry.current)
    .sort((a, b) => {
      const severity = (SEVERITY_ORDER[a.source.summary.payload.productType] ?? 3)
        - (SEVERITY_ORDER[b.source.summary.payload.productType] ?? 3)
      return severity !== 0 ? severity : byNewest(a, b)
    })
  const historic = entries
    .filter(entry => !entry.current)
    .sort(byNewest)
    .slice(0, MAX_HISTORIC_ALERTS)
  return { current, historic }
}

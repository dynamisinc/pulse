/**
 * features/controller/alerts/staffAlertsService.ts
 * ---------------------------------------------------------------------------
 * The service seam of the staff view of the alert bar (#1101). STAFF world, no UI.
 *
 *   GET  /alerts/staff       -> { alerts: StaffAlert[] }  the active set, in the bar's order
 *   POST /alerts/{id}/clear  -> 204, or 404 when it is no longer active
 *
 * The staff read says who raised each alert, which the participants' `GET /alerts` must never
 * carry (XC-002). No `exerciseId` is sent: the server scopes by the session (COR-001).
 *
 * FAIL CLOSED: a body that is not the contract rejects, so the strip says it could not read the
 * alerts rather than showing none.
 *
 * With `USE_MOCK_DATA` on, both calls run against a small in-memory set, empty to start with.
 */

import axios from 'axios'
import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'

export const STAFF_ALERT_SEVERITIES = ['info', 'advisory', 'emergency'] as const
export type StaffAlertSeverity = (typeof STAFF_ALERT_SEVERITIES)[number]

export interface StaffAlert {
  readonly id: string
  readonly severity: StaffAlertSeverity
  /** The headline exactly as participants read it. */
  readonly message: string
  /** When it was raised, scenario time (ISO). */
  readonly scenarioTime: string
  /** When it ends by itself, scenario time (ISO); null until cleared. */
  readonly expiresScenarioTime: string | null
  /** The channel that raised it; null for one raised by hand. */
  readonly sourceChannel: string | null
  readonly contentId: string | null
  readonly contentHeadline: string | null
  readonly origin: string
  readonly actingHumanId: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''
const isTextOrNull = (value: unknown): value is string | null => value === null || isText(value)
const isInstant = (value: unknown): value is string =>
  isText(value) && !Number.isNaN(Date.parse(value))

export function isStaffAlert(value: unknown): value is StaffAlert {
  return isRecord(value)
    && isText(value.id)
    && (STAFF_ALERT_SEVERITIES as readonly unknown[]).includes(value.severity)
    && isText(value.message)
    && isInstant(value.scenarioTime)
    && (value.expiresScenarioTime === null || isInstant(value.expiresScenarioTime))
    && isTextOrNull(value.sourceChannel)
    && isTextOrNull(value.contentId)
    && isTextOrNull(value.contentHeadline)
    && isText(value.origin)
    && isText(value.actingHumanId)
}

let mockAlerts: readonly StaffAlert[] = []

/** The mock set (dev and test only). */
export const staffAlertsMock = {
  set(alerts: readonly StaffAlert[]): void {
    mockAlerts = alerts
  },
  /** What the server does when a retract also clears the item's alerts. */
  clearForContent(contentId: string): void {
    mockAlerts = mockAlerts.filter(alert => alert.contentId !== contentId)
  },
}

/** The active alerts, highest severity first, then newest. */
export async function fetchStaffAlerts(signal?: AbortSignal): Promise<readonly StaffAlert[]> {
  if (USE_MOCK_DATA) return mockAlerts
  const { data } = await api.get<unknown>('/alerts/staff', signal ? { signal } : {})
  if (!isRecord(data) || !Array.isArray(data.alerts) || !data.alerts.every(isStaffAlert)) {
    throw new Error('Unrecognised alert list from GET /api/alerts/staff')
  }
  return data.alerts
}

/** Clears one alert. Resolves to false when it was already off the bar. */
export async function clearStaffAlert(id: string): Promise<boolean> {
  if (USE_MOCK_DATA) {
    const before = mockAlerts.length
    mockAlerts = mockAlerts.filter(alert => alert.id !== id)
    return mockAlerts.length < before
  }
  try {
    await api.post(`/alerts/${encodeURIComponent(id)}/clear`)
    return true
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === 404) return false
    throw error
  }
}

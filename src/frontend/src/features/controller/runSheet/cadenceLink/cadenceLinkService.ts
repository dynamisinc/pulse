/**
 * features/controller/runSheet/cadenceLink/cadenceLinkService.ts
 * ---------------------------------------------------------------------------
 * The exercise's Cadence key (#529): `/api/staff/cadence-link`. STAFF world, controllers only (the
 * server refuses everyone else). No request carries an exercise id: the server scopes it (COR-001).
 *
 * THE KEY IS A SECRET. Only the POST answer carries it, once. Nothing here logs or caches it.
 *
 * On mock data the feature reads as switched off, so the button does not show.
 */

import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'

/** Relative to the shared client's `/api` base. */
export const CADENCE_LINK_PATH = '/staff/cadence-link'

export interface CadenceLinkStatus {
  /** Whether this environment allows Cadence connections. */
  readonly enabled: boolean
  readonly linked: boolean
  readonly createdAt: string | null
  readonly createdByName: string | null
  readonly lastUsedAt: string | null
}

const OFF: CadenceLinkStatus = {
  enabled: false, linked: false, createdAt: null, createdByName: null, lastUsedAt: null,
}

export async function getCadenceLink(): Promise<CadenceLinkStatus> {
  if (USE_MOCK_DATA) return OFF
  const { data } = await api.get<Partial<CadenceLinkStatus> | null>(CADENCE_LINK_PATH)
  // Fail closed: an answer that is not the contract reads as switched off.
  return data?.enabled === true ? { ...OFF, ...data } : OFF
}

/** Makes a key and returns it. An earlier key stops working. */
export async function createCadenceKey(): Promise<string> {
  const { data } = await api.post<{ key?: unknown } | null>(CADENCE_LINK_PATH)
  if (typeof data?.key !== 'string' || data.key.length === 0) {
    throw new Error('The server did not return a key.')
  }
  return data.key
}

export async function revokeCadenceKey(): Promise<void> {
  await api.delete(CADENCE_LINK_PATH)
}

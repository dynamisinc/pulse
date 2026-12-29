/**
 * features/controller/directMessages/dmStaffProbe.ts
 * ---------------------------------------------------------------------------
 * The one request that asks whether the server offers staff direct messages: the staff list,
 * one row. KEEP IT SMALL. The staff route registry reaches this module, so it is in the entry
 * chunk participants download too: it must not import the DM service, the mock or the page.
 */

import { isAxiosError } from 'axios'
import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'

/** The env test is written out here so a live build never emits the mock (see the press mock). */
const loadMock = import.meta.env.DEV || import.meta.env.VITE_USE_MOCK_DATA === 'true'
  ? () => import('./dmStaffMock')
  : null

/**
 * True when offered. A 403 or 404 is a definite answer and returns false, so it replaces an
 * earlier true in the query cache; every other failure throws and leaves the last answer.
 */
export async function probeStaffDms(): Promise<boolean> {
  const mock = USE_MOCK_DATA && loadMock !== null ? await loadMock() : null
  let data: unknown
  try {
    ({ data } = await api.get<unknown>('/staff/dms/conversations', {
      params: { limit: 1 },
      ...(mock !== null ? { adapter: mock.dmStaffMockAdapter } : {}),
    }))
  } catch (error) {
    const status = isAxiosError(error) ? error.response?.status : undefined
    if (status === 403 || status === 404) return false
    throw error
  }
  // A 200 that is not the list (a static host answering with its page) is not an offer.
  if (!Array.isArray((data as { items?: unknown } | null)?.items)) {
    throw new Error('probeStaffDms: malformed response')
  }
  return true
}

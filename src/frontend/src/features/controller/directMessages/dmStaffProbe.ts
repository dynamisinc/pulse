/**
 * features/controller/directMessages/dmStaffProbe.ts
 * ---------------------------------------------------------------------------
 * The one request that asks whether the server offers staff direct messages: the staff list,
 * one row. KEEP IT SMALL. The staff route registry reaches this module, so it is in the entry
 * chunk participants download too: it must not import the DM service, the mock or the page.
 */

import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'

/** The env test is written out here so a live build never emits the mock (see the press mock). */
const loadMock = import.meta.env.DEV || import.meta.env.VITE_USE_MOCK_DATA === 'true'
  ? () => import('./dmStaffMock')
  : null

export async function probeStaffDms(): Promise<true> {
  const mock = USE_MOCK_DATA && loadMock !== null ? await loadMock() : null
  const { data } = await api.get<unknown>('/staff/dms/conversations', {
    params: { limit: 1 },
    ...(mock !== null ? { adapter: mock.dmStaffMockAdapter } : {}),
  })
  // A 200 that is not the list (a static host answering with its page) is not an offer.
  if (!Array.isArray((data as { items?: unknown } | null)?.items)) {
    throw new Error('probeStaffDms: malformed response')
  }
  return true
}

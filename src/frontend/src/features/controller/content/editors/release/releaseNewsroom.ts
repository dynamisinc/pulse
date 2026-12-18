/**
 * features/controller/content/editors/release/releaseNewsroom.ts
 * ---------------------------------------------------------------------------
 * "Create a newsroom for an org" (press-room story 13, W-001). STAFF world, no UI.
 *
 * Only orgs bound to a `pio` enrollment get a newsroom automatically (`OrgNewsroomProvisioner`),
 * so most org personas cannot be filed. The staff outlet API already lets a controller create one:
 * `POST /api/outlets` (controller-only) with the provisioner's shape, which is what this sends:
 *   channelId 'press', slug from the handle (else name; lowercase [a-z0-9-], unique), name = the
 *   org's display name, parentOutletId = The Wire Room, pairedPersonaId = the org, skinKey = The
 *   Wire Room's (the skin is inherited), enabled. No logo is sent: the provisioner copies the
 *   persona avatar, which this console does not hold; the newsroom can take its logo in outlet
 *   admin. No exercise id is sent (COR-001).
 * MOCK: `USE_MOCK_DATA` appends to the in-memory outlet list instead.
 */

import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { isOutletDto } from '@/features/channels/contract'
import { WIRE_ROOM_SLUG } from '@/features/press/contract'
import type { StaffOutletDto } from '../../types'
import { mockCreateOutlet } from '../../contentMock'
import { newsroomSlug } from './releaseOutlets'

export interface NewsroomOrg {
  readonly id: string
  readonly handle: string
  readonly displayName: string
}

export const NEWSROOM_ERRORS = {
  noWireRoom: 'The Wire Room outlet is missing, so a newsroom cannot be created.',
  failed: 'The newsroom could not be created. Check your role and try again.',
} as const

const MAX_SLUG_ATTEMPTS = 5

function statusOf(error: unknown): number | undefined {
  const status = (error as { response?: { status?: unknown } } | null)?.response?.status
  return typeof status === 'number' ? status : undefined
}

export async function createNewsroom(
  org: NewsroomOrg,
  outlets: readonly StaffOutletDto[],
): Promise<StaffOutletDto> {
  const wire = outlets.find(outlet => outlet.channelId === 'press'
    && outlet.slug === WIRE_ROOM_SLUG && outlet.parentOutletId === null)
  if (wire === undefined) throw new Error(NEWSROOM_ERRORS.noWireRoom)
  const taken = new Set(outlets.filter(outlet => outlet.channelId === 'press').map(o => o.slug))
  // The server counts soft-deleted slugs too, which the list never shows: on a 409 slug
  // conflict take the next -N suffix and try again.
  for (let attempt = 1; attempt <= MAX_SLUG_ATTEMPTS; attempt += 1) {
    const fields = {
      slug: newsroomSlug(org.handle, org.displayName, taken),
      name: org.displayName.trim().slice(0, 120),
      parentOutletId: wire.id,
      pairedPersonaId: org.id,
      skinKey: wire.skinKey,
    }
    if (USE_MOCK_DATA) return mockCreateOutlet(fields)
    try {
      const response = await api.post<unknown>('/outlets', {
        channelId: 'press',
        enabled: true,
        ...fields,
      })
      const data = response.data
      if (!isOutletDto(data)) throw new Error(NEWSROOM_ERRORS.failed)
      // The server's own values are kept; only a field its response omits gets a default.
      return { logoMediaId: null, enabled: true, sortOrder: 0, version: 1, ...data }
    } catch (error) {
      if (statusOf(error) === 409 && attempt < MAX_SLUG_ATTEMPTS) {
        taken.add(fields.slug)
        continue
      }
      throw new Error(NEWSROOM_ERRORS.failed, { cause: error })
    }
  }
  throw new Error(NEWSROOM_ERRORS.failed)
}

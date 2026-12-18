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
import { existingNewsroom, newsroomSlug } from './releaseOutlets'

export interface NewsroomOrg {
  readonly id: string
  readonly handle: string
  readonly displayName: string
}

export const NEWSROOM_ERRORS = {
  noWireRoom: 'The Wire Room outlet is missing, so a newsroom cannot be created.',
  failed: 'The newsroom could not be created. Try again, or ask an administrator.',
  switchedOff:
    'A newsroom exists for this organization but is switched off. Ask an administrator to enable it.',
  forbidden: 'Your role cannot create a newsroom.',
} as const

const MAX_SLUG_ATTEMPTS = 5

function statusOf(error: unknown): number | undefined {
  const status = (error as { response?: { status?: unknown } } | null)?.response?.status
  return typeof status === 'number' ? status : undefined
}

/** The staff outlet list as the server has it now (`null` when it cannot be read). */
async function freshOutlets(): Promise<StaffOutletDto[] | null> {
  try {
    const response = await api.get<unknown>('/outlets/staff')
    const data = response.data
    if (!Array.isArray(data)) return null
    return data
      .filter(isOutletDto)
      .map(row => ({ logoMediaId: null, enabled: true, sortOrder: 0, version: 1, ...row }))
  } catch {
    return null
  }
}

export async function createNewsroom(
  org: NewsroomOrg,
  outlets: readonly StaffOutletDto[],
): Promise<StaffOutletDto> {
  const wire = outlets.find(outlet => outlet.channelId === 'press'
    && outlet.slug === WIRE_ROOM_SLUG && outlet.parentOutletId === null)
  if (wire === undefined) throw new Error(NEWSROOM_ERRORS.noWireRoom)
  // `staff` is reserved by the outlet API (a literal route).
  const taken = new Set(['staff', ...outlets.filter(o => o.channelId === 'press').map(o => o.slug)])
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
      const status = statusOf(error)
      if (status === 409) {
        // A timed-out-but-created first attempt, another controller or the provisioner may have
        // made this org's newsroom already: look before creating a second one.
        const fresh = await freshOutlets()
        // Cannot look: stop rather than guess a new slug, which could duplicate a newsroom that a
        // timed-out first attempt did create.
        if (fresh === null) throw new Error(NEWSROOM_ERRORS.failed, { cause: error })
        const found = existingNewsroom(fresh, org.id)
        if (found !== undefined) {
          if (!found.enabled) throw new Error(NEWSROOM_ERRORS.switchedOff, { cause: error })
          return found
        }
        if (attempt < MAX_SLUG_ATTEMPTS) {
          taken.add(fields.slug)
          continue
        }
      }
      const message = status === 401 || status === 403
        ? NEWSROOM_ERRORS.forbidden
        : NEWSROOM_ERRORS.failed
      throw new Error(message, { cause: error })
    }
  }
  throw new Error(NEWSROOM_ERRORS.failed)
}

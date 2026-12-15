/**
 * features/staffAccount/services/staffProfileService.ts
 * ---------------------------------------------------------------------------
 * Data seam for the signed-in staff member's OWN profile (identity-auth-roles story 31, #886).
 * Live calls only, through the shared axios client:
 *
 *   GET   /api/staff/me                     -> { displayName, dynamisLinked }
 *   PATCH /api/staff/me { displayName }     -> { displayName, dynamisLinked }
 *         400 invalid-request | invalid-display-name; 403 (person disabled or deleted meanwhile);
 *         409 concurrent-change; 401 (no staff session)
 *
 * No id is ever sent: the server changes only the caller's own person. STAFF world, no UI.
 */

import axios from 'axios'
import { api } from '@/core/services/api'

const ME_ENDPOINT = '/staff/me'

/** The staff member's own profile, as the server returns it. */
export interface StaffProfile {
  readonly displayName: string
  /**
   * True when the staff record is linked to the Dynamis identity provider, which refreshes the
   * staff-record name at each Dynamis sign-in (so an edited name can be replaced there).
   */
  readonly dynamisLinked: boolean
}

/** Transport-agnostic failure: HTTP `status` (undefined = no response) + server `code`. */
export class StaffProfileError extends Error {
  readonly status?: number
  readonly code?: string

  constructor(message: string, init: { status?: number; code?: string } = {}) {
    super(message)
    this.name = 'StaffProfileError'
    this.status = init.status
    this.code = init.code
  }
}

function readCode(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const code = (data as Record<string, unknown>).error
  return typeof code === 'string' && code.length > 0 ? code : undefined
}

function toError(error: unknown, what: string): StaffProfileError {
  if (axios.isAxiosError(error)) {
    return new StaffProfileError(`${what} failed`, {
      status: error.response?.status,
      code: readCode(error.response?.data),
    })
  }
  return new StaffProfileError(`${what} failed`)
}

function parseProfile(data: unknown): StaffProfile {
  if (typeof data === 'object' && data !== null) {
    const record = data as Record<string, unknown>
    if (typeof record.displayName === 'string') {
      return { displayName: record.displayName, dynamisLinked: record.dynamisLinked === true }
    }
  }
  throw new StaffProfileError('Unexpected profile response')
}

/** Reads the caller's own profile. */
export async function getStaffProfile(): Promise<StaffProfile> {
  try {
    const response = await api.get<unknown>(ME_ENDPOINT)
    return parseProfile(response.data)
  } catch (error) {
    if (error instanceof StaffProfileError) throw error
    throw toError(error, 'Load profile')
  }
}

/** Changes the caller's own display name; resolves to the updated profile. */
export async function updateStaffDisplayName(displayName: string): Promise<StaffProfile> {
  try {
    const response = await api.patch<unknown>(ME_ENDPOINT, { displayName })
    return parseProfile(response.data)
  } catch (error) {
    if (error instanceof StaffProfileError) throw error
    throw toError(error, 'Save name')
  }
}

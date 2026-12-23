/**
 * features/controller/pressSettings/pressSettingsService.ts
 * ---------------------------------------------------------------------------
 * The staff wire calls for the approval-gate settings (press-room story 14; API: story 06),
 * through the shared axios client. STAFF data, no React.
 *
 *   GET /press/settings  -> PressApprovalSettings
 *   PUT /press/settings  -> PressApprovalSettings   (400 invalid; 409 stale `version`, with the
 *                                                    current settings in `item`)
 *
 * MOCK-FIRST: `USE_MOCK_DATA` routes both calls through `pressSettingsMock` (story 06 is not
 * merged yet). One flip point, so a real deploy fails closed.
 */

import { isAxiosError } from 'axios'
import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { REQUEST_TIMEOUT_MS } from '../lifecycle/lifecycleService'
import { pressSettingsMockAdapter } from './pressSettingsMock'
import {
  isPressApprovalSettings,
  type PressApprovalSettings,
  type PressApprovalSettingsWrite,
} from './pressSettingsTypes'

const ENDPOINT = '/press/settings'

export type PressSettingsErrorKind = 'conflict' | 'invalid' | 'forbidden' | 'unauthorized' | 'failed'

export class PressSettingsError extends Error {
  readonly kind: PressSettingsErrorKind
  /** On a `conflict`, the settings as the server holds them now (when it sent them). */
  readonly current: PressApprovalSettings | null

  constructor(
    kind: PressSettingsErrorKind,
    message: string,
    current: PressApprovalSettings | null = null,
  ) {
    super(message)
    this.name = 'PressSettingsError'
    this.kind = kind
    this.current = current
  }
}

const MESSAGES: Record<PressSettingsErrorKind, string> = {
  conflict: 'The approval settings were changed by someone else. Reload them and try again.',
  invalid: 'The server refused these settings. Nothing was saved.',
  forbidden: 'Your account cannot do this. Only a controller assigned to this exercise can '
    + 'change approval settings.',
  unauthorized: 'Your staff session has ended. Sign in again.',
  failed: 'Pulse could not complete the request. Check your connection and try again.',
}

function toError(error: unknown): PressSettingsError {
  if (error instanceof PressSettingsError) return error
  if (!isAxiosError(error) || !error.response) {
    return new PressSettingsError('failed', MESSAGES.failed)
  }
  const { status, data } = error.response
  const body = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
  const detail = typeof body.detail === 'string' && body.detail !== '' ? body.detail : null
  if (status === 409) {
    const current = isPressApprovalSettings(body.item) ? body.item : null
    return new PressSettingsError('conflict', detail ?? MESSAGES.conflict, current)
  }
  if (status === 400) return new PressSettingsError('invalid', detail ?? MESSAGES.invalid)
  if (status === 401) return new PressSettingsError('unauthorized', MESSAGES.unauthorized)
  if (status === 403) return new PressSettingsError('forbidden', MESSAGES.forbidden)
  return new PressSettingsError('failed', MESSAGES.failed)
}

const READ_DENIED = 'Your account does not have access to view the approval settings for this '
  + 'exercise.'

// Both calls are bounded (the shared client has no default timeout): a hung one ends as `failed`.
// A save that did land anyway makes the next one a 409, which the reload path handles.
const requestConfig = () => ({
  timeout: REQUEST_TIMEOUT_MS,
  ...(USE_MOCK_DATA ? { adapter: pressSettingsMockAdapter } : {}),
})

async function parsed(
  call: () => Promise<{ data: unknown }>,
  forbidden?: string,
): Promise<PressApprovalSettings> {
  let data: unknown
  try {
    data = (await call()).data
  } catch (error) {
    const failure = toError(error)
    throw failure.kind === 'forbidden' && forbidden
      ? new PressSettingsError('forbidden', forbidden)
      : failure
  }
  if (!isPressApprovalSettings(data)) {
    throw new PressSettingsError('failed', 'The approval settings response was malformed.')
  }
  return data
}

export function getPressSettings(): Promise<PressApprovalSettings> {
  return parsed(() => api.get<unknown>(ENDPOINT, requestConfig()), READ_DENIED)
}

export function savePressSettings(
  write: PressApprovalSettingsWrite,
): Promise<PressApprovalSettings> {
  return parsed(() => api.put<unknown>(ENDPOINT, write, requestConfig()))
}

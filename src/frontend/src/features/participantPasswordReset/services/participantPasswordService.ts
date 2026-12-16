/**
 * features/participantPasswordReset/services/participantPasswordService.ts
 * ---------------------------------------------------------------------------
 * Data seam for the PARTICIPANT forgot / reset pages (identity-auth-roles story 21, #576;
 * decision 6, 2026-12-15).
 *
 *   POST /auth/participant/password/forgot  { email }          (exercise host; shared base `/api`)
 *     202 (empty body) -> ALWAYS, whether or not the email matches anyone; 429 -> IP limiter
 *   POST /auth/password/reset               { token, newPassword }
 *     204                               -> password set
 *     400 { error: "invalid-token" }    -> link invalid / expired / used (uniform; terminal)
 *     400 { error: "<policy-code>" }    -> the password failed policy (participant floor: 8)
 *     429                               -> rate limited
 *
 * The reset endpoint is shared with staff (it redeems either kind of token); this module is the
 * participant-world caller and imports nothing from the staff feature.
 *
 * MOCK SEAM: with `USE_MOCK_DATA` each request carries a small adapter. Forgot answers 202 (the
 * sentinel email `limited@example.test` answers 429). Reset answers 204, except the token
 * `invalid` (400 invalid-token) and a password under 8 characters (400 password-too-short), so
 * every state of the page can be seen by hand. Live otherwise.
 *
 * CONTENT SECURITY: errors carry the HTTP status and the server's policy code ONLY: no body, no
 * cause (the request body holds an email, a reset token and a password). Nothing here logs.
 *
 * World: PARTICIPANT, pre-auth. No UI, no COBRA. Scenario time: N/A.
 */

import axios, { AxiosError, type AxiosAdapter, type AxiosRequestConfig } from 'axios'
import { api, type PulseRequestFlags } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'

const FORGOT_ENDPOINT = '/auth/participant/password/forgot'
const RESET_ENDPOINT = '/auth/password/reset'

/** Server code meaning the link itself is no good. */
export const PARTICIPANT_INVALID_TOKEN_CODE = 'invalid-token'

/** Participant floor (the server enforces it; the page only hints it). */
export const PARTICIPANT_MIN_PASSWORD_LENGTH = 8

/** Mock-only sentinels (see the module header). */
export const MOCK_PARTICIPANT_RATE_LIMITED_EMAIL = 'limited@example.test'
export const MOCK_PARTICIPANT_INVALID_TOKEN = 'invalid'

/** Status-only failure plus the server's policy code (undefined status = no response). */
export class ParticipantPasswordError extends Error {
  readonly status?: number
  readonly code?: string

  constructor(message: string, init: { status?: number; code?: string } = {}) {
    super(message)
    this.name = 'ParticipantPasswordError'
    this.status = init.status
    this.code = init.code
  }
}

function readCode(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const code = (data as Record<string, unknown>).error
  return typeof code === 'string' && code.length > 0 ? code : undefined
}

function toError(error: unknown, message: string): ParticipantPasswordError {
  if (axios.isAxiosError(error)) {
    return new ParticipantPasswordError(message, {
      status: error.response?.status,
      code: readCode(error.response?.data),
    })
  }
  return new ParticipantPasswordError(message)
}

function readBody(data: unknown): Record<string, unknown> {
  let parsed: unknown = data
  if (typeof data === 'string') {
    try {
      parsed = JSON.parse(data)
    } catch {
      parsed = undefined
    }
  }
  return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
}

function reply(config: Parameters<AxiosAdapter>[0], status: number, data: unknown = '') {
  const response = { data, status, statusText: '', headers: {}, config }
  if (status < 400) return Promise.resolve(response)
  return Promise.reject(
    new AxiosError(`Request failed with status code ${status}`, AxiosError.ERR_BAD_REQUEST, config, undefined, response),
  )
}

const mockForgotAdapter: AxiosAdapter = config => {
  const email = String(readBody(config.data).email ?? '').trim().toLowerCase()
  return reply(config, email === MOCK_PARTICIPANT_RATE_LIMITED_EMAIL ? 429 : 202)
}

const mockResetAdapter: AxiosAdapter = config => {
  const body = readBody(config.data)
  if (body.token === MOCK_PARTICIPANT_INVALID_TOKEN) {
    return reply(config, 400, { error: PARTICIPANT_INVALID_TOKEN_CODE })
  }
  if (String(body.newPassword ?? '').length < PARTICIPANT_MIN_PASSWORD_LENGTH) {
    return reply(config, 400, { error: 'password-too-short' })
  }
  return reply(config, 204)
}

function options(adapter: AxiosAdapter): AxiosRequestConfig & PulseRequestFlags {
  // Pre-auth: never attach a stored bearer, never refresh-retry.
  return { _pulseSkipAuthAttach: true, ...(USE_MOCK_DATA ? { adapter } : {}) }
}

/** Asks for a reset link. Resolves on 202; throws `ParticipantPasswordError` otherwise. */
export async function requestParticipantPasswordReset(email: string): Promise<void> {
  try {
    await api.post(FORGOT_ENDPOINT, { email }, options(mockForgotAdapter))
  } catch (error) {
    throw toError(error, 'Password reset request failed.')
  }
}

export interface ParticipantResetRequest {
  readonly token: string
  readonly newPassword: string
}

/** Sets the password. Resolves on 204; throws `ParticipantPasswordError` otherwise. */
export async function resetParticipantPassword(request: ParticipantResetRequest): Promise<void> {
  try {
    await api.post(
      RESET_ENDPOINT,
      { token: request.token, newPassword: request.newPassword },
      options(mockResetAdapter),
    )
  } catch (error) {
    throw toError(error, 'Password reset failed.')
  }
}

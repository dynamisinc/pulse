/**
 * features/staffPasswordReset/services/forgotPasswordService.ts
 * ---------------------------------------------------------------------------
 * Data seam for the staff "Forgot password?" page (identity-auth-roles story 21, #576;
 * decision 6, 2026-12-15).
 *
 *   POST /auth/password/forgot  { email, orgSlug? }   (shared axios base is `/api`)
 *     202 (empty body) -> ALWAYS, whether or not the email has an account
 *     429              -> the per-IP limiter
 *
 * The server never says whether the email exists and never returns a link, so neither does
 * this seam: it resolves `void` or throws a status-only `ForgotPasswordError`. The page folds
 * every 2xx and every 4xx except 429 into the one confirmation (see `StaffForgotPasswordPage`).
 *
 * MOCK SEAM: with `USE_MOCK_DATA` the request carries a tiny adapter that answers 202 (the
 * sentinel email `limited@example.test` answers 429, so the rate-limit copy can be seen by hand).
 * Live otherwise. The error carries the HTTP status only: no body, no cause (the request body is
 * an email address).
 *
 * World: STAFF, pre-auth. No UI here.
 */

import axios, { AxiosError, type AxiosAdapter, type AxiosRequestConfig } from 'axios'
import { api, type PulseRequestFlags } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'

const FORGOT_ENDPOINT = '/auth/password/forgot'

/** Mock-only: this address answers 429 so the rate-limit copy is reachable by hand. */
export const MOCK_FORGOT_RATE_LIMITED_EMAIL = 'limited@example.test'

export interface StaffForgotRequest {
  readonly email: string
  /** From the `/o/{slug}` address the person came from, already validated. */
  readonly orgSlug?: string
}

/** Status-only failure (`undefined` status = no response). */
export class ForgotPasswordError extends Error {
  readonly status?: number

  constructor(message: string, init: { status?: number } = {}) {
    super(message)
    this.name = 'ForgotPasswordError'
    this.status = init.status
  }
}

function reply(config: Parameters<AxiosAdapter>[0], status: number) {
  const response = { data: '', status, statusText: '', headers: {}, config }
  if (status < 400) return Promise.resolve(response)
  return Promise.reject(
    new AxiosError(`Request failed with status code ${status}`, AxiosError.ERR_BAD_REQUEST, config, undefined, response),
  )
}

const mockAdapter: AxiosAdapter = config => {
  let email = ''
  try {
    const body: unknown = typeof config.data === 'string' ? JSON.parse(config.data) : config.data
    if (typeof body === 'object' && body !== null) {
      const value = (body as Record<string, unknown>).email
      if (typeof value === 'string') email = value.trim().toLowerCase()
    }
  } catch {
    // An unreadable body is treated like a blank email: still 202 (uniform).
  }
  return reply(config, email === MOCK_FORGOT_RATE_LIMITED_EMAIL ? 429 : 202)
}

/** Asks for a reset link. Resolves on 202; throws `ForgotPasswordError` otherwise. */
export async function requestStaffPasswordReset(request: StaffForgotRequest): Promise<void> {
  const body = {
    email: request.email,
    ...(request.orgSlug ? { orgSlug: request.orgSlug } : {}),
  }
  try {
    // Pre-auth: never attach a stored bearer.
    const config: AxiosRequestConfig & PulseRequestFlags = {
      _pulseSkipAuthAttach: true,
      ...(USE_MOCK_DATA ? { adapter: mockAdapter } : {}),
    }
    await api.post(FORGOT_ENDPOINT, body, config)
  } catch (error) {
    if (axios.isAxiosError(error)) {
      throw new ForgotPasswordError('Password reset request failed.', {
        status: error.response?.status,
      })
    }
    throw new ForgotPasswordError('Password reset request failed.')
  }
}

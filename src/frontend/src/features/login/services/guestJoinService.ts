/**
 * features/login/services/guestJoinService.ts
 * ---------------------------------------------------------------------------
 * The "join with the group link" data seam (feature: easy-login, story 15):
 *
 *   POST /auth/guest  { token, displayName, joinKey }     (all in the BODY)
 *   200 -> LoginEnvelope, the SAME envelope POST /auth/login answers
 *   400 `name-invalid` (with a readable `detail`)   409 `name-taken`
 *   409 `link-closed` `link-full` `link-expired` `exercise-not-open` `exercise-ended`
 *   401 no body: the server does not know this link     429 too many joins
 *
 * `joinKey` is a random value this browser keeps until it is signed in. Sending the
 * same one again returns the SAME account, so a lost answer, a refresh or a double tap
 * cannot make two.
 *
 * As in `joinService.ts`: no console output, no stored `Authorization` header, a 20 s
 * timeout, and every failure is re-made from fixed text so it can never carry the
 * request (token, name, key). Mock data attaches at the one `USE_MOCK_DATA` flip point;
 * the token's prefix picks the outcome:
 *
 *   demo-…  joins (the name "Taken" is taken)   slow-…  the same after 1.5 s
 *   full-…  closed-…  expired-…  soon-…  ended-…  that refusal     anything else 401
 *
 * World: participant (pre-auth). No UI.
 */

import axios, { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios'
import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { SESSION_TTL_MS } from '@/core/auth/sessionResolver'
import { isExerciseRole, isParticipantRole } from '@/core/auth/roles'
import { isLoginEnvelope, type LoginEnvelope } from './participantSignInService'

const GUEST_ENDPOINT = '/auth/guest'
const GUEST_TIMEOUT_MS = 20_000
const USE_MOCK_GUEST = USE_MOCK_DATA

/** The longest name the server accepts. */
export const GUEST_NAME_MAX_LENGTH = 50

const SERVER_CODES = [
  'name-invalid',
  'name-taken',
  'link-closed',
  'link-full',
  'link-expired',
  'exercise-not-open',
  'exercise-ended',
] as const

/** Why a join failed. The page has copy for each. */
export type GuestJoinFailure =
  | (typeof SERVER_CODES)[number]
  | 'link-invalid'
  | 'rate-limited'
  | 'unreachable'

/** The only error this module throws. Holds the reason, never the request. */
export class GuestJoinError extends Error {
  readonly failure: GuestJoinFailure
  /** The server's words about the NAME (`name-invalid` only). */
  readonly nameMessage?: string

  constructor(failure: GuestJoinFailure, nameMessage?: string) {
    super(`The guest join was refused (${failure}).`)
    this.name = 'GuestJoinError'
    this.failure = failure
    this.nameMessage = nameMessage
  }
}

export interface GuestJoinRequest {
  readonly token: string
  readonly displayName: string
  readonly joinKey: string
}

/** A random key for one join attempt: 24 bytes, URL-safe. */
export function newJoinKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_')
}

function toGuestJoinError(error: unknown): GuestJoinError {
  if (!axios.isAxiosError(error)) return new GuestJoinError('unreachable')
  const status = error.response?.status
  const body = (error.response?.data ?? {}) as { code?: unknown; detail?: unknown }
  const code = SERVER_CODES.find(known => known === body.code)
  if (code !== undefined && (status === 400 || status === 409)) {
    const detail = code === 'name-invalid' && typeof body.detail === 'string'
      ? body.detail.slice(0, 200)
      : undefined
    return new GuestJoinError(code, detail)
  }
  if (status === 401 || status === 400) return new GuestJoinError('link-invalid')
  if (status === 429) return new GuestJoinError('rate-limited')
  return new GuestJoinError('unreachable')
}

/** Joins as a guest. Resolves with the envelope or throws a {@link GuestJoinError}. */
export async function joinAsGuest(request: GuestJoinRequest): Promise<LoginEnvelope> {
  let data: unknown
  try {
    const response = await api.post<unknown>(
      GUEST_ENDPOINT,
      { token: request.token, displayName: request.displayName, joinKey: request.joinKey },
      {
        timeout: GUEST_TIMEOUT_MS,
        headers: { Authorization: false },
        ...(USE_MOCK_GUEST ? { adapter: mockAdapter } : {}),
      },
    )
    data = response.data
  } catch (error) {
    throw toGuestJoinError(error)
  }
  if (!isLoginEnvelope(data)) throw new GuestJoinError('unreachable')

  // The page stores what this returns in localStorage, which is for participants only (EL-10).
  const role = (data.session as { role?: unknown } | null | undefined)?.role
  if (role !== undefined && !(isExerciseRole(role) && isParticipantRole(role))) {
    throw new GuestJoinError('link-invalid')
  }
  return data
}

// ---------------------------------------------------------------------------- mock data

const MOCK_REFUSALS: Readonly<Record<string, GuestJoinFailure>> = {
  full: 'link-full',
  closed: 'link-closed',
  expired: 'link-expired',
  soon: 'exercise-not-open',
  ended: 'exercise-ended',
}

function refuse(config: InternalAxiosRequestConfig, status: number, data: unknown): AxiosError {
  return new AxiosError(`HTTP ${status}`, AxiosError.ERR_BAD_REQUEST, config, undefined, {
    data, status, statusText: '', headers: {}, config,
  })
}

const mockAdapter: AxiosAdapter = async config => {
  const body = JSON.parse(String(config.data)) as GuestJoinRequest
  const prefix = body.token.split('-')[0] ?? ''
  if (prefix === 'slow') await new Promise(resolve => setTimeout(resolve, 1500))
  const refusal = MOCK_REFUSALS[prefix]
  if (refusal !== undefined) throw refuse(config, 409, { code: refusal })
  if (prefix !== 'demo' && prefix !== 'slow') throw refuse(config, 401, '')
  if (body.displayName.trim().toLowerCase() === 'taken') {
    throw refuse(config, 409, { code: 'name-taken' })
  }
  return {
    data: {
      token: 'mock-guest-access-token',
      refreshToken: 'mock-guest-refresh-token',
      session: {
        exerciseId: 'ex-mock-0001',
        accountId: 'acct-dreyes',
        role: 'participant',
        personaId: 'persona-dreyes_fh',
        actingHumanId: 'human-dreyes',
        isReadOnly: false,
        expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
      },
    },
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  }
}

/**
 * The planner's per-exercise participant sign-in methods (identity-auth-roles story 22, #577):
 * `GET`/`PUT /api/staff/sign-in-methods`. The exercise is the one the server resolved for the
 * staff session, never a parameter (COR-001). The view-only code is a separate switch.
 *
 * World: STAFF. Pure data module.
 */

import axios, { AxiosError, type AxiosAdapter } from 'axios'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { api } from '@/core/services/api'

const ENDPOINT = '/staff/sign-in-methods'

/** The three switches. */
export interface SignInMethodSwitches {
  readonly personalLink: boolean
  readonly dayWord: boolean
  readonly password: boolean
}

/** Only the switches to change; the server keeps the stored value of any left out. */
export type SignInMethodsUpdate = Partial<SignInMethodSwitches>

export interface SignInMethodsState extends SignInMethodSwitches {
  readonly exerciseId: string
  /** With participants, one method must stay on (the server answers 409 otherwise). */
  readonly hasParticipantAccounts: boolean
}

/** `status` is absent when the request never got a response. */
export class SignInMethodsError extends Error {
  readonly status?: number

  constructor(message: string, status?: number, cause?: unknown) {
    super(message, { cause })
    this.name = 'SignInMethodsError'
    this.status = status
  }
}

function isState(value: unknown): value is SignInMethodsState {
  if (typeof value !== 'object' || value === null) return false
  const body = value as Record<string, unknown>
  return typeof body.exerciseId === 'string'
    && [body.personalLink, body.dayWord, body.password, body.hasParticipantAccounts]
      .every(field => typeof field === 'boolean')
}

let mockState: SignInMethodsState = {
  exerciseId: 'ex-mock-0001',
  personalLink: true,
  dayWord: true,
  password: true,
  hasParticipantAccounts: true,
}

const mockAdapter: AxiosAdapter = config => {
  if (config.method === 'put') {
    const next = { ...mockState, ...JSON.parse(String(config.data)) as SignInMethodsUpdate }
    if (!next.personalLink && !next.dayWord && !next.password) {
      const response = { data: '', status: 409, statusText: 'Conflict', headers: {}, config }
      return Promise.reject(new AxiosError('Conflict', AxiosError.ERR_BAD_REQUEST, config, null, response))
    }
    mockState = next
  }
  return Promise.resolve({ data: mockState, status: 200, statusText: 'OK', headers: {}, config })
}

const mockConfig = USE_MOCK_DATA ? { adapter: mockAdapter } : undefined

async function read(request: Promise<{ data: unknown }>): Promise<SignInMethodsState> {
  let data: unknown
  try {
    data = (await request).data
  } catch (error) {
    const status = axios.isAxiosError(error) ? error.response?.status : undefined
    throw new SignInMethodsError('The sign-in methods request failed.', status, error)
  }
  if (!isState(data)) throw new SignInMethodsError('The sign-in methods response was malformed.')
  return data
}

export function getSignInMethods(): Promise<SignInMethodsState> {
  return read(api.get<unknown>(ENDPOINT, mockConfig))
}

export function setSignInMethods(update: SignInMethodsUpdate): Promise<SignInMethodsState> {
  return read(api.put<unknown>(ENDPOINT, update, mockConfig))
}

/**
 * features/liveAi/liveAiService.ts
 * ---------------------------------------------------------------------------
 * The two live-AI switches (autonomy-safety story 08):
 *
 *   GET/PUT /api/org/live-ai     the caller's own organization (org admin only)
 *   GET/PUT /api/staff/live-ai   the server-resolved exercise (planner writes)
 *
 * Neither request names an organization or an exercise: the server resolves both
 * from the session (COR-001). An exercise can use live AI only when BOTH are on
 * and this server has a live provider (`available`).
 *
 * World: STAFF. Data only.
 */
import axios, { type AxiosAdapter } from 'axios'
import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'

/** Which switch: the whole organization's, or the current exercise's. */
export type LiveAiScope = 'organization' | 'exercise'

export interface LiveAiState {
  /** This scope's own switch. */
  readonly enabled: boolean
  /** Whether this server has a live AI provider at all. */
  readonly available: boolean
  /** Exercise scope only: the organization's switch, which wins when off. */
  readonly allowedByOwner?: boolean
}

const ENDPOINT: Readonly<Record<LiveAiScope, string>> = {
  organization: '/org/live-ai',
  exercise: '/staff/live-ai',
}

/** A failed read or write; `status` is absent when the server never answered. */
export class LiveAiError extends Error {
  readonly status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'LiveAiError'
    this.status = status
  }
}

const mock = { organization: true, exercise: true }

/** Serves dev and tests without a backend, keeping writes for the life of the tab. */
const mockAdapter: AxiosAdapter = config => {
  const scope: LiveAiScope = config.url === ENDPOINT.organization ? 'organization' : 'exercise'
  if (config.method?.toLowerCase() === 'put') {
    mock[scope] = (JSON.parse(config.data as string) as { enabled: boolean }).enabled
  }
  const data: LiveAiState = {
    enabled: mock[scope],
    available: true,
    ...(scope === 'exercise' ? { allowedByOwner: mock.organization } : {}),
  }
  return Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config })
}

/** Fails closed on an out-of-shape body: "off" or "on" is never guessed. */
function parse(scope: LiveAiScope, data: unknown): LiveAiState {
  const body = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>
  if (
    typeof body.enabled !== 'boolean' ||
    typeof body.available !== 'boolean' ||
    (scope === 'exercise' && typeof body.allowedByOwner !== 'boolean')
  ) {
    throw new LiveAiError('The live AI response was empty or malformed.')
  }
  return {
    enabled: body.enabled,
    available: body.available,
    ...(scope === 'exercise' ? { allowedByOwner: body.allowedByOwner as boolean } : {}),
  }
}

async function send(scope: LiveAiScope, enabled?: boolean): Promise<LiveAiState> {
  const config = USE_MOCK_DATA ? { adapter: mockAdapter } : undefined
  let data: unknown
  try {
    const response = enabled === undefined
      ? await api.get<unknown>(ENDPOINT[scope], config)
      : await api.put<unknown>(ENDPOINT[scope], { enabled }, config)
    data = response.data
  } catch (error) {
    throw new LiveAiError(
      error instanceof Error ? error.message : 'The live AI request failed.',
      axios.isAxiosError(error) ? error.response?.status : undefined,
    )
  }
  return parse(scope, data)
}

/** The React Query key of a switch, shared by every panel that reads it. */
export const liveAiQueryKey = (scope: LiveAiScope) => ['staff', 'live-ai', scope] as const

/** Reads a switch. */
export const getLiveAi = (scope: LiveAiScope): Promise<LiveAiState> => send(scope)

/** Sets a switch and returns the server's resulting state. */
export const setLiveAi = (scope: LiveAiScope, enabled: boolean): Promise<LiveAiState> =>
  send(scope, enabled)

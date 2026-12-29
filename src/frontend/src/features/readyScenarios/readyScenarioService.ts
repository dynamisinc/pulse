/**
 * features/readyScenarios/readyScenarioService.ts
 * ---------------------------------------------------------------------------
 * The ready-made scenarios and loading one into the current exercise
 * (exercise-build-golive story 13):
 *
 *   GET  /api/staff/ready-scenarios              planner
 *   POST /api/staff/ready-scenarios/{key}/load   planner; adds only what is missing
 *
 * Neither request names an exercise: the server resolves it from the session (COR-001).
 *
 * World: STAFF. Data only.
 */
import axios, { type AxiosAdapter } from 'axios'
import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'

export interface ReadyScenario {
  /** The same key names the matching scenario in Cadence. */
  readonly key: string
  readonly name: string
  readonly theme: string
  readonly place: string
  readonly summary: string
  readonly personaCount: number
  readonly postCount: number
  readonly publishedStoryCount: number
  readonly draftHeadlines: readonly string[]
}

export interface ReadyScenarioList {
  /** False once the exercise is past build and staged. */
  readonly canLoad: boolean
  /** The scenario this exercise already holds. */
  readonly loadedKey: string | null
  readonly scenarios: readonly ReadyScenario[]
}

/** What one load added. */
export interface ReadyScenarioLoaded {
  readonly key: string
  readonly personasAdded: number
  readonly personasKept: number
  readonly postsAdded: number
  readonly storiesPublished: number
  readonly storiesDrafted: number
  /** False when the exercise already had an AI scenario of its own. */
  readonly aiScenarioSet: boolean
}

/** A failed request; `status` is absent when the server never answered. */
export class ReadyScenarioError extends Error {
  readonly status?: number
  /** The server's own sentence for the planner. */
  readonly detail?: string

  constructor(message: string, status?: number, detail?: string) {
    super(message)
    this.name = 'ReadyScenarioError'
    this.status = status
    this.detail = detail
  }
}

const ENDPOINT = '/staff/ready-scenarios'

const MOCK_KEY = 'dark-switch'
const MOCK_SCENARIOS: readonly ReadyScenario[] = [
  {
    key: MOCK_KEY,
    name: 'Operation Dark Switch',
    theme: 'Cyberattack',
    place: 'Larkmoor County',
    summary: 'Ransomware locks the offices of an electric cooperative while scammers target its customers.',
    personaCount: 15,
    postCount: 10,
    publishedStoryCount: 2,
    draftHeadlines: ['Sample breaking story', 'Sample follow-up story'],
  },
]
let mockLoadedKey: string | null = null

/** Serves dev and tests without a backend, keeping a load for the life of the tab. */
const mockAdapter: AxiosAdapter = config => {
  const ok = (data: unknown) =>
    Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config })
  if (config.method?.toLowerCase() !== 'post') {
    return ok({ canLoad: true, loadedKey: mockLoadedKey, scenarios: MOCK_SCENARIOS })
  }
  const first = mockLoadedKey === null
  mockLoadedKey = MOCK_KEY
  return ok({
    key: MOCK_KEY,
    personasAdded: first ? 15 : 0,
    personasKept: first ? 0 : 15,
    postsAdded: first ? 10 : 0,
    storiesPublished: first ? 2 : 0,
    storiesDrafted: first ? 2 : 0,
    aiScenarioSet: true,
  })
}

async function send<T>(request: () => Promise<{ data: T }>): Promise<T> {
  try {
    return (await request()).data
  } catch (error) {
    const response = axios.isAxiosError(error) ? error.response : undefined
    const detail = (response?.data as { detail?: unknown } | undefined)?.detail
    throw new ReadyScenarioError(
      error instanceof Error ? error.message : 'The request failed.',
      response?.status,
      typeof detail === 'string' ? detail : undefined,
    )
  }
}

const config = USE_MOCK_DATA ? { adapter: mockAdapter } : undefined

/** Lists the scenarios and which one the current exercise holds. */
export async function getReadyScenarios(): Promise<ReadyScenarioList> {
  const list = await send(() => api.get<ReadyScenarioList>(ENDPOINT, config))
  if (!Array.isArray(list?.scenarios)) {
    throw new ReadyScenarioError('The scenario list was empty or malformed.')
  }
  return list
}

/** Loads one scenario into the current exercise. Safe to repeat. */
export const loadReadyScenario = (key: string): Promise<ReadyScenarioLoaded> =>
  send(() => api.post<ReadyScenarioLoaded>(
    `${ENDPOINT}/${encodeURIComponent(key)}/load`, undefined, config,
  ))

/**
 * features/liveAi/scenarioService.ts
 * ---------------------------------------------------------------------------
 * The situation live AI plays in the current exercise (engine-content-seed story 04):
 *
 *   GET /api/staff/scenario   any staff member of the exercise
 *   PUT /api/staff/scenario   planner or controller
 *
 * Neither request names an exercise: the server resolves it from the session (COR-001).
 *
 * World: STAFF. Data only.
 */
import axios, { type AxiosAdapter } from 'axios'
import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'

/** How fast the public's worry grows while nobody answers it. */
export const SCENARIO_PACES = ['slow', 'standard', 'fast'] as const
export type ScenarioPace = (typeof SCENARIO_PACES)[number]

/** The text staff type. */
export interface ScenarioText {
  readonly situation: string
  readonly concern: string
  readonly expectation: string
  readonly hashtag: string
  readonly responseWindowMinutes: number
  readonly pace: ScenarioPace
}

export interface Scenario extends ScenarioText {
  /** False until somebody saved a scenario or seeded the sample one. */
  readonly saved: boolean
  /** The stored text is the built-in sample, not this exercise's own. */
  readonly isStarter: boolean
  /** The AI is playing it now. */
  readonly running: boolean
  /** It writes nothing right now: paused, or stopped by the kill switch. */
  readonly held: boolean
  readonly exerciseLive: boolean
  /** How many personas the AI may post as. */
  readonly castCount: number
}

/** A failed read or write; `status` is absent when the server never answered. */
export class ScenarioError extends Error {
  readonly status?: number
  /** What the server said is wrong with the text. */
  readonly serverMessage?: string

  constructor(message: string, status?: number, serverMessage?: string) {
    super(message)
    this.name = 'ScenarioError'
    this.status = status
    this.serverMessage = serverMessage
  }
}

const ENDPOINT = '/staff/scenario'

let mock: Scenario = {
  saved: false,
  isStarter: false,
  situation: '',
  concern: '',
  expectation: '',
  hashtag: '',
  responseWindowMinutes: 15,
  pace: 'standard',
  running: false,
  held: false,
  exerciseLive: true,
  castCount: 6,
}

/** Serves dev and tests without a backend, keeping writes for the life of the tab. */
const mockAdapter: AxiosAdapter = config => {
  if (config.method?.toLowerCase() === 'put') {
    const text = JSON.parse(config.data as string) as ScenarioText
    mock = { ...mock, ...text, saved: true, running: true }
  }
  return Promise.resolve({ data: mock, status: 200, statusText: 'OK', headers: {}, config })
}

const isPace = (value: unknown): value is ScenarioPace =>
  SCENARIO_PACES.some(pace => pace === value)

/** Fails closed on an out-of-shape body: "the AI is running" is never guessed. */
function parse(data: unknown): Scenario {
  const body = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>
  const { situation, concern, expectation, hashtag, responseWindowMinutes, pace } = body
  const { saved, isStarter, running, held, exerciseLive, castCount } = body
  if (
    typeof situation !== 'string' ||
    typeof concern !== 'string' ||
    typeof expectation !== 'string' ||
    (hashtag !== null && typeof hashtag !== 'string') ||
    typeof responseWindowMinutes !== 'number' ||
    !isPace(pace) ||
    typeof saved !== 'boolean' ||
    typeof isStarter !== 'boolean' ||
    typeof running !== 'boolean' ||
    typeof held !== 'boolean' ||
    typeof exerciseLive !== 'boolean' ||
    typeof castCount !== 'number'
  ) {
    throw new ScenarioError('The scenario response was empty or malformed.')
  }
  return {
    situation,
    concern,
    expectation,
    hashtag: hashtag ?? '',
    responseWindowMinutes,
    pace,
    saved,
    isStarter,
    running,
    held,
    exerciseLive,
    castCount,
  }
}

/** The one sentence a 400 carries, whether plain text, a JSON string or a problem body. */
function serverMessage(data: unknown): string | undefined {
  if (typeof data === 'string') return data.trim() || undefined
  const body = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>
  return [body.error, body.detail, body.title].find(value => typeof value === 'string')
}

async function send(text?: ScenarioText): Promise<Scenario> {
  const config = USE_MOCK_DATA ? { adapter: mockAdapter } : undefined
  let data: unknown
  try {
    const response = text === undefined
      ? await api.get<unknown>(ENDPOINT, config)
      : await api.put<unknown>(ENDPOINT, text, config)
    data = response.data
  } catch (error) {
    const response = axios.isAxiosError(error) ? error.response : undefined
    throw new ScenarioError(
      error instanceof Error ? error.message : 'The scenario request failed.',
      response?.status,
      response?.status === 400 ? serverMessage(response.data) : undefined,
    )
  }
  return parse(data)
}

/** Reads the scenario of the current exercise. */
export const getScenario = (): Promise<Scenario> => send()

/** Saves it and returns what the server stored, and whether the AI is playing it. */
export const saveScenario = (text: ScenarioText): Promise<Scenario> => send(text)

/**
 * features/evaluator/services/timelineMock.ts
 * ---------------------------------------------------------------------------
 * MOCK-BUILD timeline (`USE_MOCK_DATA` only): an axios adapter for `GET /evaluation/timeline`
 * that serves `mockData.ts`'s D6 event log in story 05's row shape, so a mock build renders
 * through the same hook and components as a real one. Honours the server filters and paging.
 * The `mock` extras on each row (storyline, replay jump, D6 decorations) exist only here.
 *
 * Three rows are added so the taken-down, setup / pre-start and noise renderings are visible.
 */

import { AxiosHeaders, type AxiosAdapter } from 'axios'
import { zonedLocalToInstant } from '@/features/controller/content/zonedTime'
import type { TimelineEvent } from '../types'
import { TIMELINE_EVENTS } from './mockData'
import { scenarioClock } from './scenarioTime'
import type {
  TimelinePage,
  TimelineRow,
  TimelineRowChannel,
  TimelineRowFlags,
  TimelineRowOrigin,
} from './timelineService'

/** The zone of the mock exercise context, so rows read as the D6 clock times. */
const MOCK_TIME_ZONE = 'America/New_York'
const MOCK_SCENARIO_DATE = '2026-08-18'
const MOCK_WALL_START = Date.parse('2026-12-01T14:00:00Z')
const DEFAULT_LIMIT = 200

const NO_FLAGS: TimelineRowFlags = {
  takenDown: false,
  retracted: false,
  edited: false,
  revised: false,
  setup: false,
  preStart: false,
}

function scenarioIso(t: number): string {
  const local = `${MOCK_SCENARIO_DATE}T${scenarioClock(t)}`
  return (zonedLocalToInstant(local, MOCK_TIME_ZONE) ?? new Date(0)).toISOString()
}

function originOf(origin: string): TimelineRowOrigin {
  if (origin.startsWith('INJ')) return 'inject'
  if (origin.startsWith('PARTICIPANT')) return 'participant'
  if (origin.startsWith('SIMCELL') || origin.startsWith('CONTROLLER')) return 'persona'
  return 'engine'
}

const CHANNEL_OF: Record<TimelineEvent['channel'], TimelineRowChannel> = {
  PULSE: 'social',
  PORTAL: 'news',
  WIRE: 'press',
  STAFF: 'system',
  'OFF-PLATFORM': 'system',
}

function toRow(event: TimelineEvent): TimelineRow {
  const channel = CHANNEL_OF[event.channel]
  const handleAt = event.actor.indexOf(' @')
  const isPost = channel === 'social' && !event.isSystem
  return {
    id: event.id,
    kind: channel === 'news' || channel === 'press' ? 'content_published' : 'post',
    channel,
    scenarioTime: scenarioIso(event.t),
    wallClockTime: new Date(MOCK_WALL_START + event.t * 60_000).toISOString(),
    actorName: handleAt > 0 ? event.actor.slice(0, handleAt) : event.actor,
    personaHandle: handleAt > 0 ? event.actor.slice(handleAt + 1) : null,
    origin: originOf(event.origin),
    actingHumanName: event.humanAttribution,
    text: event.text,
    mediaCount: 0,
    flags: NO_FLAGS,
    target: { type: isPost ? 'post' : 'contentItem', id: event.id },
    mock: {
      storyline: event.storyline,
      t: event.t,
      replayChannel: channel === 'news' ? 'portal' : 'pulse',
      tag: event.isDial ? 'DIAL' : event.isSystem ? 'SYSTEM' : event.isOffPlatform ? 'OFF-PLATFORM' : undefined,
      offPlatform: event.isOffPlatform,
      dial: event.isDial,
    },
  }
}

function buildRows(): TimelineRow[] {
  const rows = TIMELINE_EVENTS.map(toRow)
  // The "toxic spill" rumor was later taken down (story 05: original row + takedown row).
  const rumor = rows.find(row => row.text.startsWith('Heard from a plant worker'))
  if (rumor) {
    rumor.flags = { ...NO_FLAGS, takenDown: true }
    rows.push({
      ...rumor,
      id: `takedown:${rumor.id}`,
      kind: 'takedown',
      scenarioTime: scenarioIso(24),
      wallClockTime: null,
      mock: { storyline: 'Millbrook Rumor', t: 24, replayChannel: 'pulse' },
    })
  }
  const extra = (id: string, t: number, overrides: Partial<TimelineRow>): TimelineRow => ({
    id,
    kind: 'post',
    channel: 'social',
    scenarioTime: scenarioIso(t),
    wallClockTime: new Date(MOCK_WALL_START + t * 60_000).toISOString(),
    actorName: 'Dana Reyes',
    personaHandle: '@dreyes_fh',
    origin: 'persona',
    actingHumanName: null,
    text: '',
    mediaCount: 0,
    flags: NO_FLAGS,
    target: { type: 'post', id },
    mock: { storyline: 'All', t, replayChannel: 'pulse' },
    ...overrides,
  })
  rows.push(
    extra('post:mock-setup', 0, {
      text: 'Lovely morning at the Millbrook reservoir.',
      flags: { ...NO_FLAGS, setup: true, preStart: true },
    }),
    extra('post:mock-noise', 12, { text: 'Anyone else see the line at the coffee place?', origin: 'noise' }),
  )
  return rows.sort((a, b) => Date.parse(b.scenarioTime) - Date.parse(a.scenarioTime))
}

function asList(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

/** The page the real endpoint would answer with for these params. */
export function mockTimelinePage(params: Record<string, unknown>): TimelinePage {
  const channels = asList(params.channel)
  const origins = asList(params.origin)
  const from = typeof params.from === 'string' ? Date.parse(params.from) : null
  const to = typeof params.to === 'string' ? Date.parse(params.to) : null
  const q = typeof params.q === 'string' ? params.q.toLowerCase() : ''
  const limit = typeof params.limit === 'number' ? params.limit : DEFAULT_LIMIT

  const matching = buildRows().filter(row => {
    const at = Date.parse(row.scenarioTime)
    if (channels.length > 0 && !channels.includes(row.channel)) return false
    if (origins.length > 0 && !origins.includes(row.origin)) return false
    if (params.includeNoise !== true && row.origin === 'noise') return false
    if (from !== null && at < from) return false
    if (to !== null && at > to) return false
    return `${row.actorName} ${row.personaHandle ?? ''} ${row.text}`.toLowerCase().includes(q)
  })

  const before = typeof params.before === 'string' ? params.before : null
  const start = before === null ? 0 : matching.findIndex(row => row.id === before) + 1
  const items = matching.slice(start, start + limit)
  const last = items[items.length - 1]
  return {
    timeZone: MOCK_TIME_ZONE,
    items,
    nextBefore: last && start + limit < matching.length ? last.id : null,
  }
}

export const timelineMockAdapter: AxiosAdapter = config =>
  Promise.resolve({
    data: mockTimelinePage((config.params ?? {}) as Record<string, unknown>),
    status: 200,
    statusText: 'OK',
    headers: new AxiosHeaders(),
    config,
  })

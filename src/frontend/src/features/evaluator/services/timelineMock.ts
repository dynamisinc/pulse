/**
 * features/evaluator/services/timelineMock.ts
 * ---------------------------------------------------------------------------
 * MOCK-BUILD timeline (`USE_MOCK_DATA` only): an axios adapter for `GET /evaluation/timeline`
 * that serves `mockData.ts`'s D6 event log in story 05's row shape, so a mock build renders
 * through the same hook and components as a real one. Honours the server filters and paging.
 * Evaluator notes (evaluator-tools 02): two seeded note rows, and an adapter for
 * `POST /evaluation/notes` that keeps added notes until reload, so a mock build works end to end.
 *
 * The `mock` extras on each row (storyline, replay jump, D6 decorations) exist only here.
 *
 * Times, null fields and handles are written as the server writes them. Rows are added so the
 * taken-down, setup / pre-start, noise, inject, alert and unresolved-actor renderings are visible.
 */

import { AxiosError, AxiosHeaders, type AxiosAdapter } from 'axios'
import type { TimelineEvent } from '../types'
import { TIMELINE_EVENTS } from './mockData'
import { scenarioClock } from './scenarioTime'
import { newestFirst } from './timelineFeed'
import type {
  TimelinePage,
  TimelineRow,
  TimelineRowChannel,
  TimelineRowFlags,
  TimelineRowOrigin,
  TimelineRowWire,
} from './timelineService'
import type { NoteCategory, TimelineNoteWire } from './notesService'

/** The zone of the mock exercise context, so rows read as the D6 clock times. */
const MOCK_TIME_ZONE = 'America/New_York'
const MOCK_SCENARIO_DATE = '2026-08-18'
/** New York's offset on that date. */
const MOCK_ZONE_OFFSET = '-04:00'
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
  return `${MOCK_SCENARIO_DATE}T${scenarioClock(t)}:00.0000000${MOCK_ZONE_OFFSET}`
}

function wallIso(t: number): string {
  return new Date(MOCK_WALL_START + t * 60_000).toISOString().replace('Z', '0000+00:00')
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
    wallClockTime: wallIso(event.t),
    actorName: handleAt > 0 ? event.actor.slice(0, handleAt) : event.actor,
    personaHandle: handleAt > 0 ? event.actor.slice(handleAt + 2) : null,
    origin: originOf(event.origin),
    actingHumanName: event.humanAttribution,
    text: event.text,
    mediaCount: channel === 'news' || channel === 'press' ? null : 0,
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
      mediaCount: null,
      actingHumanName: 'K. Ward',
      takedownCategory: 'real-world-reference',
      mock: { storyline: 'Millbrook Rumor', t: 24, replayChannel: 'pulse' },
    })
  }
  const extra = (id: string, t: number, overrides: Partial<TimelineRow>): TimelineRow => ({
    id,
    kind: 'post',
    channel: 'social',
    scenarioTime: scenarioIso(t),
    wallClockTime: wallIso(t),
    actorName: 'Dana Reyes',
    personaHandle: 'dreyes_fh',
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
  // An older takedown, with no server record: no acting human and no category (story 07).
  const unrecorded = extra('post:mock-unrecorded', 18, {
    text: 'My neighbour at 14 Alder Lane works at the plant, go and ask him.',
    flags: { ...NO_FLAGS, takenDown: true },
  })
  rows.push(unrecorded, {
    ...unrecorded,
    id: `takedown:${unrecorded.id}`,
    kind: 'takedown',
    scenarioTime: scenarioIso(22),
    wallClockTime: null,
    mediaCount: null,
  })
  // Rows as the server writes them: no handle, no media count; alerts have no wall time.
  const other = (
    kind: TimelineRow['kind'],
    channel: TimelineRowChannel,
    t: number,
    target: TimelineRow['target'],
    overrides: Partial<TimelineRow>,
  ) => extra(`${kind}:${target.id}`, t, {
    kind,
    channel,
    target,
    personaHandle: null,
    mediaCount: null,
    mock: { storyline: 'All', t, replayChannel: channel === 'social' ? 'pulse' : 'portal' },
    ...overrides,
  })
  rows.push(
    other('inject_fired', 'system', 13, { type: 'injectItem', id: 'mock-inject-41' }, {
      actorName: 'Inject 041',
      origin: 'inject',
      actingHumanName: 'K. Ward',
      text: 'Chlorine odor reports reach local media',
    }),
    other('alert_issued', 'news', 31, { type: 'alert', id: 'mock-alert' }, {
      actorName: 'Advisory alert',
      wallClockTime: null,
      text: 'Boil water advisory for Zones 2 to 4.',
    }),
    other('content_published', 'news', 35, { type: 'contentItem', id: 'mock-unresolved' }, {
      actorName: null,
      origin: 'engine',
      text: 'Schools switch to bottled water.',
    }),
  )
  rows.push(...noteRows(rows))
  return rows.sort(newestFirst)
}

interface MockNote {
  id: string
  author: string
  category: NoteCategory
  body: string
  anchorKind: 'post' | 'moment'
  anchorPostId?: string
  /** Minutes into the mock arc when it was written. */
  t: number
}

const MOCK_NOTE_AUTHOR = 'You (mock evaluator)'
const SEEDED_NOTES: readonly MockNote[] = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    author: 'M. Ortiz',
    category: 'improvement',
    body: 'Rumor sat unanswered for several minutes.\nPIO had the facts and did not post them.',
    anchorKind: 'post',
    anchorPostId: 'post:mock-noise',
    t: 26,
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    author: 'R. Chen',
    category: 'strength',
    body: 'EOC and PIO agreed one message before releasing it.',
    anchorKind: 'moment',
    t: 33,
  },
]
let addedNotes: MockNote[] = []

/** For tests: forget the notes added through the mock POST. */
export function resetMockNotes(): void {
  addedNotes = []
}

/** The post a note can be anchored to, by the id its "Add note" control sends. */
function anchorPost(rows: readonly TimelineRow[], postId: string): TimelineRow | undefined {
  return rows.find(row => (row.kind === 'post' || row.kind === 'reply')
    && row.target.type === 'post' && row.target.id === postId)
}

/** Note rows as the server writes them (`notesService.noteFromWire` reads the `note` object). */
function noteRows(rows: readonly TimelineRow[]): TimelineRow[] {
  return [...SEEDED_NOTES, ...addedNotes].map(note => {
    const post = note.anchorPostId === undefined ? undefined : anchorPost(rows, note.anchorPostId)
    const row: TimelineRowWire = {
      id: `note:${note.id}`,
      kind: 'note',
      channel: 'system',
      scenarioTime: scenarioIso(note.t),
      wallClockTime: wallIso(note.t),
      actorName: note.author,
      personaHandle: null,
      origin: 'evaluator',
      actingHumanName: null,
      text: note.body,
      mediaCount: null,
      flags: NO_FLAGS,
      target: { type: 'note', id: note.id },
      note: {
        category: note.category,
        anchor: {
          kind: note.anchorKind,
          scenarioTime: post?.scenarioTime ?? scenarioIso(note.t),
          postId: note.anchorPostId ?? null,
          postAuthorHandle: post?.personaHandle ?? null,
          postExcerpt: post?.text.slice(0, 140) ?? null,
        },
      } satisfies TimelineNoteWire,
    }
    return row as TimelineRow
  })
}

export const noteMockAdapter: AxiosAdapter = config => {
  const body = JSON.parse(String(config.data)) as Partial<MockNote> & { body: string }
  const postId = body.anchorPostId
  const reply = (status: number, data: unknown) => (
    { data, status, statusText: String(status), headers: new AxiosHeaders(), config }
  )
  if (postId !== undefined && !anchorPost(buildRows(), postId)) {
    // As the server: an empty body.
    return Promise.reject(
      new AxiosError('Not found', AxiosError.ERR_BAD_REQUEST, config, null, reply(404, '')),
    )
  }
  const id = `00000000-0000-4000-9000-${String(addedNotes.length + 1).padStart(12, '0')}`
  addedNotes = [...addedNotes, {
    id,
    author: MOCK_NOTE_AUTHOR,
    category: body.category ?? 'observation',
    body: body.body,
    anchorKind: body.anchorKind ?? 'moment',
    ...(postId !== undefined ? { anchorPostId: postId } : {}),
    // The mock server's "now": after everything already on the timeline.
    t: Math.max(...buildRows().map(row => row.mock?.t ?? 0), ...addedNotes.map(n => n.t)) + 1,
  }]
  // The 201 body is the new note's timeline row.
  return Promise.resolve(reply(201, buildRows().find(row => row.id === `note:${id}`)))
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
    return `${row.actorName ?? ''} ${row.personaHandle ?? ''} ${row.text}`.toLowerCase().includes(q)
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

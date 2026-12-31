/**
 * features/evaluator/services/timelineService.ts
 * ---------------------------------------------------------------------------
 * THE ONE PLACE that knows the wire shape of the evaluator timeline
 * (`GET /api/evaluation/timeline`, evaluation-timeline story 05): the response DTO, the query
 * parameters and the request. If the server contract moves, reconcile it here (and in
 * `timelineMock.ts`, which imports these types). STAFF world, no UI.
 *
 * Exercise scope (XC-001): the server takes it from the session. No exercise id is ever sent.
 */

import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import {
  isTakedownCategory,
  type TakedownCategory,
} from '@/features/controller/services/takedownCategories'
import { noteFromWire, type TimelineNote } from './notesService'
import { timelineMockAdapter } from './timelineMock'

export const TIMELINE_URL = '/evaluation/timeline'

export type TimelineRowKind =
  | 'post'
  | 'reply'
  | 'takedown'
  | 'content_published'
  | 'content_revised'
  | 'content_retracted'
  | 'alert_issued'
  | 'alert_cleared'
  | 'alert_expired'
  | 'inject_fired'
  | 'note'

/** `system`: inject firings, and anything whose stored channel the server does not know. */
export type TimelineRowChannel = 'social' | 'news' | 'press' | 'weather' | 'system'

export type TimelineRowOrigin = 'participant' | 'persona' | 'inject' | 'engine' | 'noise'

export interface TimelineRowFlags {
  takenDown: boolean
  retracted: boolean
  edited: boolean
  revised: boolean
  setup: boolean
  preStart: boolean
}

export interface TimelineRowTarget {
  type: 'post' | 'contentItem' | 'alert' | 'injectItem' | 'note'
  id: string
  /** Omitted when there is no parent, or it is outside the exercise. */
  parentId?: string
}

/** Mock-build-only extras (never sent by the server): storyline, replay jump, D6 decorations. */
export interface TimelineMockExtras {
  storyline: string
  /** Minutes into the mock arc, for "View in situ". */
  t: number
  replayChannel: 'portal' | 'pulse'
  /** Replaces the kind word for D6 rows the server has no kind for (dial, system). */
  tag?: string
  offPlatform?: boolean
  dial?: boolean
}

export interface TimelineRow {
  id: string
  kind: TimelineRowKind
  channel: TimelineRowChannel
  /** ISO 8601 with the exercise zone's offset (e.g. `-04:00`), not `Z`. */
  scenarioTime: string
  /** ISO 8601 UTC (`+00:00`); `null` where the source keeps none. */
  wallClockTime: string | null
  /** `null` when the persona or outlet does not resolve in the exercise. */
  actorName: string | null
  personaHandle: string | null
  /** `evaluator` on note rows only; it is not an origin filter value (story 02). */
  origin: TimelineRowOrigin | 'evaluator'
  actingHumanName: string | null
  text: string
  /** A number on `post` and `reply` rows only. */
  mediaCount: number | null
  flags: TimelineRowFlags
  target: TimelineRowTarget
  /** On a `takedown` row with a server record only (story 07); absent otherwise. */
  takedownCategory?: TakedownCategory
  /** On a `note` row only (evaluator-tools story 02); mapped by `notesService`. */
  note?: TimelineNote
  mock?: TimelineMockExtras
}

/** A row as received: `takedownCategory` and `note` are not trusted until checked. */
export type TimelineRowWire = Omit<TimelineRow, 'takedownCategory' | 'note'> & {
  takedownCategory?: unknown
  note?: unknown
}

export interface TimelinePage {
  timeZone: string
  /** Newest first by (scenarioTime, wallClockTime (null first), id), all descending. */
  items: TimelineRow[]
  nextBefore: string | null
}

/** The server-side filters. Empty arrays / absent values mean "no filter". */
export interface TimelineQuery {
  channel: readonly TimelineRowChannel[]
  origin: readonly TimelineRowOrigin[]
  /** Scenario-time bounds, inclusive, ISO. */
  from?: string
  to?: string
  q?: string
  includeNoise: boolean
}

export const TIMELINE_QUERY_MAX_CHARS = 100

/**
 * Query params: only what differs from the server's defaults is sent. `channel` and `origin` go out
 * as repeated keys and everything else once (the server answers 400 otherwise); `q` is cut to the
 * server's limit.
 */
export function timelineParams(query: TimelineQuery, before?: string): Record<string, unknown> {
  return {
    ...(before !== undefined ? { before } : {}),
    ...(query.channel.length > 0 ? { channel: query.channel } : {}),
    ...(query.origin.length > 0 ? { origin: query.origin } : {}),
    ...(query.from !== undefined ? { from: query.from } : {}),
    ...(query.to !== undefined ? { to: query.to } : {}),
    ...(query.q !== undefined ? { q: query.q.slice(0, TIMELINE_QUERY_MAX_CHARS) } : {}),
    ...(query.includeNoise ? { includeNoise: true } : {}),
  }
}

/** Keeps only a known takedown category; anything else is absent, never shown as text. */
function fromWire({ takedownCategory, note, ...rest }: TimelineRowWire): TimelineRow {
  const row: TimelineRow = rest.kind === 'note' ? { ...rest, note: noteFromWire(note) } : rest
  return isTakedownCategory(takedownCategory) ? { ...row, takedownCategory } : row
}

/** One page: the newest when `before` is absent. Throws on a response that is not a page. */
export async function fetchTimeline(
  query: TimelineQuery,
  before?: string,
  signal?: AbortSignal,
): Promise<TimelinePage> {
  const response = await api.get<Omit<TimelinePage, 'items'> & { items: TimelineRowWire[] }>(TIMELINE_URL, {
    params: timelineParams(query, before),
    ...(signal ? { signal } : {}),
    // Repeatable params as `channel=a&channel=b` (ASP.NET binding), not `channel[]=a`.
    paramsSerializer: { indexes: null },
    ...(USE_MOCK_DATA ? { adapter: timelineMockAdapter } : {}),
  })
  // A 200 that is not a page (an HTML fallback, say) must never read as "no events".
  if (!Array.isArray(response.data?.items)) {
    throw new Error('Unexpected timeline response')
  }
  return { ...response.data, items: response.data.items.map(fromWire) }
}

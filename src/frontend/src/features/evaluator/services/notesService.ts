/**
 * features/evaluator/services/notesService.ts
 * ---------------------------------------------------------------------------
 * Evaluator notes on the live timeline (evaluator-tools story 02, EVL-020). THE ONE PLACE that
 * knows the wire shape of a note, both ways:
 *  - write: `POST /api/evaluation/notes` with `{ category, body, anchorKind, anchorPostId? }`;
 *  - read: the `note` object on a timeline row of kind `note` (`noteFromWire`, applied by
 *    `timelineService`). The row's own fields carry the rest: `actorName` = author, `text` = body,
 *    `scenarioTime` / `wallClockTime` = when it was written.
 * A field the server names differently is one edit here (plus `timelineMock.ts`, which writes the
 * wire shape, typed `TimelineNoteWire`). STAFF world, no UI.
 *
 * Author, exercise and times are the server's alone: none of them is ever sent (XC-001, COR-053).
 *
 * The defaults the product owner approved (30 Dec 2026) also live here: who may use notes, the
 * categories, the default category and the length limit.
 */

import { isAxiosError } from 'axios'
import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { noteMockAdapter } from './timelineMock'

export const NOTES_URL = '/evaluation/notes'

/** Only evaluators write and see notes (open question 1). */
export function canUseNotes(role: string | undefined): boolean {
  return role === 'evaluator'
}

export type NoteCategory = 'strength' | 'improvement' | 'observation'

/** In key order: Alt+1, Alt+2, Alt+3 (D6-003). */
export const NOTE_CATEGORIES: readonly { value: NoteCategory; label: string }[] = [
  { value: 'strength', label: 'STRENGTH' },
  { value: 'improvement', label: 'IMPROVEMENT' },
  { value: 'observation', label: 'OBSERVATION' },
]

export const DEFAULT_NOTE_CATEGORY: NoteCategory = 'observation'

/** UTF-16 units, as `nvarchar(500)` counts them. */
export const NOTE_MAX_CHARS = 500

export type NoteAnchorKind = 'post' | 'moment'

export interface TimelineNoteAnchor {
  kind: NoteAnchorKind
  /** Post anchors only, as are the handle and excerpt. */
  postId?: string
  authorHandle?: string
  excerpt?: string
  /** The post's scenario time, or the moment's. */
  scenarioTime?: string
}

export interface TimelineNote {
  /** Absent when the server sends one this client does not know: never shown as raw text. */
  category?: NoteCategory
  anchor?: TimelineNoteAnchor
}

/** The `note` object as the server writes it. */
export interface TimelineNoteWire {
  category: NoteCategory
  anchor: {
    kind: NoteAnchorKind
    scenarioTime: string
    /** `null` on a moment, and on a post the server cannot resolve. */
    postId: string | null
    /** No "@". */
    postAuthorHandle: string | null
    /** At most 140 characters. */
    postExcerpt: string | null
  }
}

export interface NoteDraft {
  category: NoteCategory
  body: string
  anchorKind: NoteAnchorKind
  anchorPostId?: string
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? value as Record<string, unknown>
    : undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function anchorFromWire(value: unknown): TimelineNoteAnchor | undefined {
  const wire = asRecord(value)
  const kind = wire?.kind
  if (!wire || (kind !== 'post' && kind !== 'moment')) return undefined
  const postId = asString(wire.postId)
  const authorHandle = asString(wire.postAuthorHandle)
  const excerpt = asString(wire.postExcerpt)
  const scenarioTime = asString(wire.scenarioTime)
  return {
    kind,
    ...(postId !== undefined ? { postId } : {}),
    ...(authorHandle !== undefined ? { authorHandle } : {}),
    ...(excerpt !== undefined ? { excerpt } : {}),
    ...(scenarioTime !== undefined ? { scenarioTime } : {}),
  }
}

/** The `note` object of a timeline row. */
export function noteFromWire(value: unknown): TimelineNote {
  const wire = asRecord(value)
  const category = NOTE_CATEGORIES.find(option => option.value === wire?.category)?.value
  const anchor = anchorFromWire(wire?.anchor)
  return {
    ...(category !== undefined ? { category } : {}),
    ...(anchor !== undefined ? { anchor } : {}),
  }
}

/**
 * The body as it is sent and counted: line ends as `\n`, tabs as spaces, other control characters
 * removed (the server refuses them, and a paste can carry them), then trimmed. A body with nothing
 * visible (only whitespace and format characters such as U+200B) is empty, as the server has it.
 */
export function cleanNoteBody(raw: string): string {
  const cleaned = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '')
    .trim()
  return /[^\s\p{Cf}]/u.test(cleaned) ? cleaned : ''
}

/** Saves a note and returns its timeline row id. Throws unless the server says it was saved. */
export async function createNote(draft: NoteDraft): Promise<string> {
  const response = await api.post<unknown>(
    NOTES_URL,
    {
      category: draft.category,
      body: cleanNoteBody(draft.body),
      anchorKind: draft.anchorKind,
      ...(draft.anchorPostId !== undefined ? { anchorPostId: draft.anchorPostId } : {}),
    },
    { timeout: 20_000, ...(USE_MOCK_DATA ? { adapter: noteMockAdapter } : {}) },
  )
  // A 200 that is not a note (an HTML fallback, say) must never read as "saved".
  const id = asString(asRecord(response.data)?.id)
  if (id === undefined) throw new Error('Unexpected note response')
  return id
}

/** Gateway answers that App Service can send after the server has already written the note. */
const GATEWAY_STATUSES: readonly number[] = [502, 503, 504]

/**
 * No answer at all (a timeout, a network error) or only the gateway's: the server may still have
 * saved the note.
 */
export function isLostResponse(error: unknown): boolean {
  if (!isAxiosError(error)) return false
  return !error.response || GATEWAY_STATUSES.includes(error.response.status)
}

/** A readable reason a save failed. Never the server's own text. */
export function noteErrorMessage(error: unknown, anchorKind: NoteAnchorKind): string {
  if (isLostResponse(error)) {
    return 'The note may have been saved. Check the timeline before saving again.'
  }
  const status = isAxiosError(error) ? error.response?.status : undefined
  if (status === 403) return 'Could not save: you are not allowed to add notes on this exercise.'
  if (status === 404 && anchorKind === 'post') {
    return 'Could not save: that post could not be found.'
  }
  if (status === 400) return 'Could not save: the server did not accept this note.'
  return 'Could not save the note. Your text is still here; try again.'
}

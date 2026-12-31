/**
 * features/controller/services/personaHistoryService.ts
 * ---------------------------------------------------------------------------
 * The staff SEAM for a persona's backdated post history (persona-management story 04, #56).
 * STAFF world, pure service module: no React, no theme, no telemetry (the console hook
 * `usePersonaHistory` emits the one `steering_action` `persona_history_add`; the server emits its
 * own XC-004 `post` events).
 *
 *   POST /api/staff/personas/{id}/history           201  add 1..50 backdated posts, all or nothing
 *   GET  /api/staff/personas/{id}/history           200  the persona's setup posts, newest first
 *   POST /api/staff/personas/{id}/history/generate  200  AI DRAFTS (`{ drafts, note? }`); no save
 *   DELETE /api/staff/personas/{id}/history/{postId} 204  remove one setup post
 *
 * The live take-down stays controller-only; history has its own delete.
 *
 * Who / when (server-enforced, mirrored by the mock): planner or controller of THIS exercise (read
 * only denied), and only while the exercise is in build or staged. Refusals the console shows
 * VERBATIM (`PERSONA_HISTORY_TEXT`, pinned by a test): 409 lifecycle, 409 archived persona,
 * 400 "Item {n}: the time must be before {limit} (scenario time)." and, for generation only, 503
 * "AI generation isn't set up for this environment." or "AI generation failed. Try again in a
 * minute.". Failures reject with a `PersonaEditError` whose `message` is ready to show.
 *
 * Mock mode (`USE_MOCK_DATA`) routes to `personaHistoryMock`, which implements the same rules and
 * writes the posts into the mock post store, so the participant profile timeline shows them.
 */

import axios from 'axios'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { api } from '@/core/services/api'
import {
  PERSONA_EDIT_TIMEOUT_MS,
  PersonaEditError,
  serverSentence,
  toPersonaEditError,
} from '@/features/controller/personaEdit/personaEditService'
import * as mock from './personaHistoryMock'
import {
  PERSONA_HISTORY_TEXT,
  type GenerateHistoryRequest,
  type GenerateHistoryResult,
  type HistoryContext,
  type HistoryDraft,
  type HistoryItemInput,
  type HistoryPost,
} from './personaHistoryTypes'

export * from './personaHistoryTypes'

/** Generation calls an AI provider (up to 2 attempts a chunk): the server allows 120 s. */
export const GENERATE_TIMEOUT_MS = 120_000

function basePath(personaId: string): string {
  return `/staff/personas/${encodeURIComponent(personaId)}/history`
}

/** Failure -> a `PersonaEditError` with history copy for the statuses that need it. */
function toHistoryError(
  failure: unknown,
  generation: boolean,
  deletion = false,
): PersonaEditError {
  const error = toPersonaEditError(failure)
  if (deletion && error.status === 404) {
    return new PersonaEditError('notFound', PERSONA_HISTORY_TEXT.postGone, {
      status: 404,
      cause: error,
    })
  }
  if (error.kind === 'forbidden') {
    return new PersonaEditError('forbidden', PERSONA_HISTORY_TEXT.forbidden, {
      ...(error.status !== undefined ? { status: error.status } : {}),
      cause: error,
    })
  }
  if (generation && error.status === 503) {
    // 503 is either "not set up" or "AI generation failed. Try again in a minute.": the server's
    // own text verbatim, the not-set-up sentence when it sent none.
    const sentence = serverSentence(
      axios.isAxiosError(error.cause) ? error.cause.response?.data : undefined,
    )
    return new PersonaEditError('server', sentence ?? PERSONA_HISTORY_TEXT.noProvider, {
      status: 503,
      cause: error,
    })
  }
  if (error.status === 429) {
    return new PersonaEditError('server', PERSONA_HISTORY_TEXT.rateLimited, {
      status: 429,
      cause: error,
    })
  }
  return error
}

function parsePost(value: unknown): HistoryPost | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const body = value as Record<string, unknown>
  const time = body.scenarioTime ?? body.createdScenarioTime
  if (typeof body.id !== 'string' || typeof body.text !== 'string' || typeof time !== 'string') {
    return undefined
  }
  return { id: body.id, text: body.text, scenarioTime: time }
}

function parsePosts(data: unknown): readonly HistoryPost[] {
  const list: unknown = Array.isArray(data)
    ? data
    : typeof data === 'object' && data !== null && 'posts' in data
      ? (data as { posts: unknown }).posts
      : undefined
  if (!Array.isArray(list)) {
    throw new PersonaEditError('malformed', PERSONA_HISTORY_TEXT.malformed)
  }
  return list.flatMap(item => {
    const post = parsePost(item)
    return post === undefined ? [] : [post]
  })
}

function parseDrafts(data: unknown): GenerateHistoryResult {
  const body = typeof data === 'object' && data !== null ? data as Record<string, unknown> : {}
  if (!Array.isArray(body.drafts)) {
    throw new PersonaEditError('malformed', PERSONA_HISTORY_TEXT.malformed)
  }
  const drafts = body.drafts.flatMap((item: unknown): HistoryDraft[] => {
    if (typeof item !== 'object' || item === null) return []
    const draft = item as Record<string, unknown>
    return typeof draft.text === 'string' && typeof draft.scenarioTime === 'string'
      ? [{ text: draft.text, scenarioTime: draft.scenarioTime }]
      : []
  })
  const note = typeof body.note === 'string' && body.note.trim() !== '' ? body.note.trim() : undefined
  return { drafts, ...(note !== undefined ? { note } : {}) }
}

/** Adds the items as backdated setup posts (all or nothing). Resolves with the created posts. */
export async function addPersonaHistory(
  personaId: string,
  items: readonly HistoryItemInput[],
  context: HistoryContext,
  confirmParticipantAccount = false,
): Promise<readonly HistoryPost[]> {
  try {
    if (USE_MOCK_DATA) return mock.mockAddHistory(personaId, items, context)
    const response = await api.post<unknown>(
      basePath(personaId),
      { items, ...(confirmParticipantAccount ? { confirmParticipantAccount } : {}) },
      { timeout: PERSONA_EDIT_TIMEOUT_MS },
    )
    return parsePosts(response.data)
  } catch (failure) {
    throw toHistoryError(failure, false)
  }
}

/** The persona's history (setup) posts, newest first. */
export async function listPersonaHistory(personaId: string): Promise<readonly HistoryPost[]> {
  try {
    if (USE_MOCK_DATA) return mock.mockListHistory(personaId)
    const response = await api.get<unknown>(basePath(personaId), {
      timeout: PERSONA_EDIT_TIMEOUT_MS,
    })
    return parsePosts(response.data)
  } catch (failure) {
    throw toHistoryError(failure, false)
  }
}

/** Asks the AI for drafts. Nothing is saved; the staff review them first. */
export async function generatePersonaHistory(
  personaId: string,
  request: GenerateHistoryRequest,
  context: HistoryContext,
): Promise<GenerateHistoryResult> {
  try {
    if (USE_MOCK_DATA) return mock.mockGenerateHistory(personaId, request, context)
    const response = await api.post<unknown>(`${basePath(personaId)}/generate`, request, {
      timeout: GENERATE_TIMEOUT_MS,
    })
    return parseDrafts(response.data)
  } catch (failure) {
    throw toHistoryError(failure, true)
  }
}

/** Removes one setup post of this persona (204). 404 / 409 reject with the text to show. */
export async function deletePersonaHistoryPost(personaId: string, postId: string): Promise<void> {
  try {
    if (USE_MOCK_DATA) {
      mock.mockDeleteHistoryPost(personaId, postId)
      return
    }
    await api.delete(`${basePath(personaId)}/${encodeURIComponent(postId)}`, {
      timeout: PERSONA_EDIT_TIMEOUT_MS,
    })
  } catch (failure) {
    throw toHistoryError(failure, false, true)
  }
}

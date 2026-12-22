/**
 * features/controller/personaEdit/personaCreateService.ts
 * ---------------------------------------------------------------------------
 * The WRITE seam of persona CREATE (persona-management story 03 + persona-operation story 05,
 * #55). Staff world, pure service module — no React, no theme, no telemetry (the console hook
 * `usePersonaCreate` emits the one `steering_action`; the server emits none, DP-9).
 *
 *   POST /api/staff/personas      Content-Type: application/json
 *   body  { displayName, handle, personaType, audienceBand?, verified?, avatarMediaId? }
 *
 * Contract (docs/features/persona-management/03-*.md, "Build decisions 2026-12-16"):
 *   201  the new `StaffPersonaResponseDto` (signed `avatarUrl`; `createdByStaff: true`);
 *   400  a plain sentence — an invalid body; 409 a plain sentence — the handle is taken in this
 *        exercise (`"@{handle} is already used in this exercise."`). Both are shown VERBATIM;
 *   401 / 403 / 415 / 5xx / network get staff copy (the edit service's mapping, with the two
 *        edit-worded messages replaced).
 * A failure rejects with a `PersonaEditError` (same class: `kind` + ready-to-show `message`).
 *
 * ## Retry
 * A create is NOT idempotent, but a retry after an ambiguous failure is safe: a second POST of
 * the same handle answers 409 "already used", which tells the controller the first one landed.
 * No client scope is sent (COR-001): the staff session binds the exercise.
 *
 * Mock / live: `USE_MOCK_DATA` routes the same call through `personaCreateMock`.
 */

import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import type { StaffPersona } from '@/features/personas'
import { personaCreateMockAdapter } from './personaCreateMock'
import type { CreatePersonaBody } from './personaCreateForm'
import {
  PERSONA_EDIT_ERROR_TEXT,
  PERSONA_EDIT_TIMEOUT_MS,
  PersonaEditError,
  parseStaffPersonaResponse,
  toPersonaEditError,
} from './personaEditService'

/** Staff copy where the edit service's wording would be wrong for a create. */
export const PERSONA_CREATE_ERROR_TEXT = {
  rejectedFallback: 'The server rejected this persona.',
  forbidden:
    'You are not allowed to create personas in this exercise. Only a planner or controller '
    + 'assigned to it can, and a read-only session cannot.',
  malformed:
    'The server created the persona but sent back a reply this console could not read. '
    + 'Reopen the persona list to confirm it exists before creating it again.',
} as const

/** Maps anything thrown by the POST to a ready-to-show {@link PersonaEditError}. */
export function toPersonaCreateError(failure: unknown): PersonaEditError {
  const error = toPersonaEditError(failure)
  if (error.kind === 'forbidden') {
    return new PersonaEditError('forbidden', PERSONA_CREATE_ERROR_TEXT.forbidden, {
      ...(error.status !== undefined ? { status: error.status } : {}),
      cause: error,
    })
  }
  if (error.kind === 'rejected' && error.message === PERSONA_EDIT_ERROR_TEXT.rejectedFallback) {
    return new PersonaEditError('rejected', PERSONA_CREATE_ERROR_TEXT.rejectedFallback, {
      ...(error.status !== undefined ? { status: error.status } : {}),
      cause: error,
    })
  }
  return error
}

/** Creates a persona; resolves with the new staff persona. Rejects with a `PersonaEditError`. */
export async function createPersona(body: CreatePersonaBody): Promise<StaffPersona> {
  let data: unknown
  try {
    const response = await api.post<unknown>('/staff/personas', body, {
      headers: { 'Content-Type': 'application/json' },
      timeout: PERSONA_EDIT_TIMEOUT_MS,
      ...(USE_MOCK_DATA ? { adapter: personaCreateMockAdapter } : {}),
    })
    data = response.data
  } catch (failure) {
    throw toPersonaCreateError(failure)
  }

  const created = parseStaffPersonaResponse(data, undefined)
  if (created === undefined) {
    // The write probably landed: the caller still invalidates the persona reads.
    throw new PersonaEditError('malformed', PERSONA_CREATE_ERROR_TEXT.malformed, {
      mayHaveSaved: true,
    })
  }
  return created
}

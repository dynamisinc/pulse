/**
 * features/controller/personaEdit/personaLifecycleService.ts
 * ---------------------------------------------------------------------------
 * The WRITE seam of the persona lifecycle actions (persona-management story 01, #53). STAFF
 * world, pure service module: no React, no theme, no telemetry (the console hook
 * `usePersonaLifecycle` emits the one `steering_action` per action; the server emits none).
 *
 *   POST /api/staff/personas/{id}/archive          200  soft archive (idempotent, XC-010)
 *   POST /api/staff/personas/{id}/restore          200  restore (idempotent)
 *   POST /api/staff/personas/{id}/save-to-library  201  a new library template built from it
 *   PUT  /api/staff/personas/{id}/castable         200  `{ castable }` -> the staff persona (#971)
 *
 * Gates (server-enforced; the console hides controls it knows will be refused): archive and
 * restore are planner or controller of THIS exercise, read-only denied. Save to library also
 * needs the template write gate (org admin, or a planner on any exercise of the org).
 *
 * Failures reject with a `PersonaEditError` (`kind` + ready-to-show `message`). The server's
 * 409 sentences are shown VERBATIM: archive `"This persona is a participant's account and
 * cannot be archived."`, save-to-library `"@{handle} is already used in this organization's
 * library."`. 401 / 403 / 404 / 5xx / network get staff copy.
 *
 * Archive and restore answer 200; the body is the updated persona when the server sends one
 * (read with the same tolerant parser as an edit) and otherwise ignored: the caller refetches
 * the persona list, which is the source of truth. A retry is safe (both are idempotent).
 */

import { USE_MOCK_DATA } from '@/core/config/mockData'
import { api } from '@/core/services/api'
import type { PersonaLibraryTemplate, StaffPersona } from '@/features/personas'
import { parseTemplate } from '@/features/personaLibrary/services/templateService'
import { personaLifecycleMockAdapter } from './personaLifecycleMock'
import {
  PERSONA_EDIT_TIMEOUT_MS,
  PersonaEditError,
  parseStaffPersonaResponse,
  toPersonaEditError,
} from './personaEditService'

export const PERSONA_LIFECYCLE_ERROR_TEXT = {
  castForbidden:
    'You are not allowed to change the AI cast in this exercise. Only a planner or controller '
    + 'assigned to it can, and a read-only session cannot.',
  forbidden:
    'You are not allowed to archive or restore personas in this exercise. Only a planner or '
    + 'controller assigned to it can, and a read-only session cannot.',
  saveForbidden:
    'You are not allowed to save to the persona library. You need to be a planner or controller '
    + 'of this exercise and also an organization admin or a planner on one of this '
    + 'organization\'s exercises.',
  malformed:
    'The server saved the template but sent back a reply this console could not read. Open the '
    + 'Persona library to confirm it exists before saving again.',
} as const

function toLifecycleError(failure: unknown, forbidden: string): PersonaEditError {
  const error = toPersonaEditError(failure)
  if (error.kind === 'forbidden') {
    return new PersonaEditError('forbidden', forbidden, {
      ...(error.status !== undefined ? { status: error.status } : {}),
      cause: error,
    })
  }
  return error
}

async function post(path: string, id: string, forbidden: string): Promise<unknown> {
  try {
    const response = await api.post<unknown>(
      `/staff/personas/${encodeURIComponent(id)}/${path}`,
      undefined,
      {
        timeout: PERSONA_EDIT_TIMEOUT_MS,
        ...(USE_MOCK_DATA ? { adapter: personaLifecycleMockAdapter } : {}),
      },
    )
    return response.data
  } catch (failure) {
    throw toLifecycleError(failure, forbidden)
  }
}

/** Archives a persona. Resolves with the updated persona when the server sent one. */
export async function archivePersona(id: string): Promise<StaffPersona | undefined> {
  return parseStaffPersonaResponse(
    await post('archive', id, PERSONA_LIFECYCLE_ERROR_TEXT.forbidden),
    id,
  )
}

/** Restores an archived persona. Resolves with the updated persona when the server sent one. */
export async function restorePersona(id: string): Promise<StaffPersona | undefined> {
  return parseStaffPersonaResponse(
    await post('restore', id, PERSONA_LIFECYCLE_ERROR_TEXT.forbidden),
    id,
  )
}

/** Saves a persona to the org library as a NEW template (a snapshot; never linked). */
export async function savePersonaToLibrary(id: string): Promise<PersonaLibraryTemplate> {
  const data = await post('save-to-library', id, PERSONA_LIFECYCLE_ERROR_TEXT.saveForbidden)
  const template = parseTemplate(data)
  if (template === undefined) {
    throw new PersonaEditError('malformed', PERSONA_LIFECYCLE_ERROR_TEXT.malformed, {
      mayHaveSaved: true,
    })
  }
  return template
}

/**
 * Engine cast toggle (#971): sets whether the AI may post as the persona. Idempotent. Resolves
 * with the updated persona when the server sent a readable one. The server's 409 sentences
 * (bound to a participant / archived) are shown verbatim through `PersonaEditError.message`.
 */
export async function setPersonaCastable(
  id: string,
  castable: boolean,
): Promise<StaffPersona | undefined> {
  try {
    const response = await api.put<unknown>(
      `/staff/personas/${encodeURIComponent(id)}/castable`,
      { castable },
      {
        timeout: PERSONA_EDIT_TIMEOUT_MS,
        ...(USE_MOCK_DATA ? { adapter: personaLifecycleMockAdapter } : {}),
      },
    )
    return parseStaffPersonaResponse(response.data, id)
  } catch (failure) {
    throw toLifecycleError(failure, PERSONA_LIFECYCLE_ERROR_TEXT.castForbidden)
  }
}

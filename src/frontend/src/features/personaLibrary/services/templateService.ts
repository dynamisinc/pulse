/**
 * features/personaLibrary/services/templateService.ts
 * ---------------------------------------------------------------------------
 * The API seam for the org persona-template library (persona-management story 01, #53). STAFF
 * world, pure service module: no React, no theme, no telemetry (template actions are outside
 * any exercise: the server writes an operational log line only, no XC-004 event).
 *
 *   GET   /api/staff/persona-templates?includeArchived=false        list        (read gate)
 *   POST  /api/staff/persona-templates                               201 template (write gate)
 *   PATCH /api/staff/persona-templates/{id}                          200 template (merge-patch)
 *   POST  /api/staff/persona-templates/{id}/clone                    201 the copy
 *   POST  /api/staff/persona-templates/{id}/archive | /restore       200 (idempotent)
 *
 * The organization comes from the server-resolved session, never the body (and another
 * organization's id is a bare 404). The write gate is an `orgAdmin` session or a planner
 * assignment on any exercise of the org; the READ gate is any live staff session of the org.
 * The frontend cannot see "planner on any exercise" (see `useCanWriteLibrary`), so a 403 is
 * mapped to clear copy below.
 *
 * Errors: every failure rejects with the `PersonaEditError` the persona services use (`kind` +
 * ready-to-show `message`). A 400 / 409 sentence is shown VERBATIM (409 is
 * `"@{handle} is already used in this organization's library."`); 401 / 403 / 404 / 5xx /
 * network get staff copy.
 *
 * ## Response shape (an assumption, flagged in the story report)
 * The contract fixes the template MODEL, not the JSON: the parser accepts `archived: boolean`
 * and/or `archivedAt: string | null` (either marks it archived), strips nulls, and rebuilds the
 * template from known keys only. `kind` falls back to the type's kind when the server omits it.
 *
 * Mock / live: `USE_MOCK_DATA` routes the same calls through `templateMock`.
 */

import { USE_MOCK_DATA } from '@/core/config/mockData'
import { api } from '@/core/services/api'
import {
  isPersonaType,
  type AudienceBand,
  type PersonaLibraryTemplate,
} from '@/features/personas'
import {
  PersonaEditError,
  toPersonaEditError,
} from '@/features/controller/personaEdit/personaEditService'
import { templateMockAdapter } from './templateMock'

const BASE = '/staff/persona-templates'
const TIMEOUT_MS = 30_000
const ORG_TYPES: readonly string[] = ['agency', 'news-outlet', 'weather-scientific', 'business']
const BANDS: readonly string[] = ['nano', 'micro', 'mid', 'large', 'mega']

/** Staff copy for the failures that are not the server's own 400 / 409 sentence. */
export const TEMPLATE_ERROR_TEXT = {
  forbidden:
    'You are not allowed to change the persona library. Only an organization admin, or a planner '
    + 'on one of this organization\'s exercises, can.',
  notFound:
    'This template was not found in your organization\'s library. It may have been removed; '
    + 'reload the library.',
  rejectedFallback: 'The server rejected this template.',
  malformed:
    'The server replied, but this console could not read the reply. Reload the library to '
    + 'confirm the change before trying again.',
} as const

/** The body of a create (`POST`) or a merge-patch (`PATCH`): the same members. */
export interface TemplateBody {
  readonly displayName?: string
  readonly handle?: string
  readonly personaType?: string
  readonly audienceBand?: AudienceBand
  readonly verified?: boolean
  /** `null` clears (patch only). */
  readonly bio?: string | null
  readonly voiceNotes?: string
  readonly backstory?: string | null
}

/** Maps anything thrown by a template call to a ready-to-show error. */
export function toTemplateError(failure: unknown): PersonaEditError {
  const error = toPersonaEditError(failure)
  if (error.kind === 'forbidden') {
    return new PersonaEditError('forbidden', TEMPLATE_ERROR_TEXT.forbidden, {
      ...(error.status !== undefined ? { status: error.status } : {}),
      cause: error,
    })
  }
  if (error.kind === 'notFound') {
    return new PersonaEditError('notFound', TEMPLATE_ERROR_TEXT.notFound, {
      ...(error.status !== undefined ? { status: error.status } : {}),
      cause: error,
    })
  }
  if (error.kind === 'rejected' && error.message === 'The server rejected this edit.') {
    return new PersonaEditError('rejected', TEMPLATE_ERROR_TEXT.rejectedFallback, {
      ...(error.status !== undefined ? { status: error.status } : {}),
      cause: error,
    })
  }
  return error
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Reads one template body, or `undefined` when it is not a template. Tolerant of nulls. */
export function parseTemplate(data: unknown): PersonaLibraryTemplate | undefined {
  if (!isRecord(data)) return undefined
  const {
    id, displayName, handle, kind, personaType, verified, audienceBand, bio, voiceNotes,
    backstory, archived, archivedAt, createdAt, updatedAt,
  } = data
  if (typeof id !== 'string' || id === '') return undefined
  if (typeof displayName !== 'string' || displayName === '') return undefined
  if (typeof handle !== 'string' || handle === '') return undefined
  if (!isPersonaType(personaType)) return undefined
  if (typeof verified !== 'boolean') return undefined
  if (typeof audienceBand !== 'string' || !BANDS.includes(audienceBand)) return undefined
  if (typeof voiceNotes !== 'string') return undefined
  return {
    id,
    displayName,
    handle: handle.replace(/^@/, ''),
    kind: kind === 'human' || kind === 'org'
      ? kind
      : ORG_TYPES.includes(personaType) ? 'org' : 'human',
    personaType,
    verified,
    audienceBand: audienceBand as AudienceBand,
    voiceNotes,
    archived: archived === true || typeof archivedAt === 'string',
    ...(typeof bio === 'string' && bio !== '' ? { bio } : {}),
    ...(typeof backstory === 'string' && backstory !== '' ? { backstory } : {}),
    ...(typeof createdAt === 'string' ? { createdAt } : {}),
    ...(typeof updatedAt === 'string' ? { updatedAt } : {}),
  }
}

/** Reads a list body; a non-array or any unreadable element rejects the whole read. */
function parseTemplateList(data: unknown): PersonaLibraryTemplate[] | undefined {
  if (!Array.isArray(data)) return undefined
  const parsed = data.map(parseTemplate)
  return parsed.every(template => template !== undefined)
    ? (parsed as PersonaLibraryTemplate[])
    : undefined
}

/** `GET` the library. Archived templates only with `includeArchived`. */
export async function listTemplates(includeArchived: boolean): Promise<PersonaLibraryTemplate[]> {
  let data: unknown
  try {
    const response = await api.get<unknown>(BASE, {
      params: { includeArchived },
      timeout: TIMEOUT_MS,
      ...(USE_MOCK_DATA ? { adapter: templateMockAdapter } : {}),
    })
    data = response.data
  } catch (failure) {
    throw toTemplateError(failure)
  }
  const list = parseTemplateList(data)
  if (list === undefined) {
    throw new PersonaEditError('malformed', TEMPLATE_ERROR_TEXT.malformed)
  }
  return list
}

async function send(
  method: 'post' | 'patch',
  url: string,
  body: TemplateBody | undefined,
): Promise<PersonaLibraryTemplate> {
  let data: unknown
  try {
    const response = await api.request<unknown>({
      method,
      url,
      ...(body !== undefined ? { data: body } : {}),
      headers: {
        'Content-Type': method === 'patch' ? 'application/merge-patch+json' : 'application/json',
      },
      timeout: TIMEOUT_MS,
      ...(USE_MOCK_DATA ? { adapter: templateMockAdapter } : {}),
    })
    data = response.data
  } catch (failure) {
    throw toTemplateError(failure)
  }
  const template = parseTemplate(data)
  if (template === undefined) {
    throw new PersonaEditError('malformed', TEMPLATE_ERROR_TEXT.malformed, { mayHaveSaved: true })
  }
  return template
}

const itemUrl = (id: string) => `${BASE}/${encodeURIComponent(id)}`

export const createTemplate = (body: TemplateBody) => send('post', BASE, body)
export const patchTemplate = (id: string, body: TemplateBody) => send('patch', itemUrl(id), body)
export const cloneTemplate = (id: string) => send('post', `${itemUrl(id)}/clone`, undefined)
export const archiveTemplate = (id: string) => send('post', `${itemUrl(id)}/archive`, undefined)
export const restoreTemplate = (id: string) => send('post', `${itemUrl(id)}/restore`, undefined)

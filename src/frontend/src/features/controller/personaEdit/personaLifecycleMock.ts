/**
 * features/controller/personaEdit/personaLifecycleMock.ts
 * ---------------------------------------------------------------------------
 * The MOCK adapter for the persona lifecycle routes (persona-management story 01, #53). Dev/UAT
 * on mock data and tests ONLY: `personaLifecycleService` routes through it only when
 * `USE_MOCK_DATA` is true.
 *
 *   POST /staff/personas/{id}/archive         200 the persona with `archived: true` (idempotent)
 *   POST /staff/personas/{id}/restore         200 the persona (idempotent)
 *   POST /staff/personas/{id}/save-to-library 201 a new template built from the persona
 *   PUT  /staff/personas/{id}/castable        200 the persona with `castable` set (#971); the same
 *                                             value again is a 200 no-op; a body that is not
 *                                             `{ castable: boolean }` is 400
 *
 * EXACT texts the console shows verbatim (`PERSONA_LIFECYCLE_MESSAGES`, pinned by a test):
 *   409 archive  `"This persona is a participant's account and cannot be archived."` while an
 *                active participant enrollment names the persona. The mock models the mock
 *                participant session's persona (`persona-dreyes_fh`) as enrolled, plus any id
 *                passed to `setMockEnrolledPersonaIds` (tests);
 *   409 save     the template 409 `"@{handle} is already used in this organization's library."`;
 *   404          an unknown persona, empty body.
 * An archived persona STAYS in the mock directory (so the participant projection, `personaById`
 * and every post's author lookup still resolve it); only the STAFF list read leaves it out unless
 * asked (`personaService`'s staff mock adapter). It keeps its handle (still taken).
 *
 * The directory is written through `personaEditMock`'s own seam (`replaceInDirectory` is private
 * there), so an archive/restore replaces the entry via `updateMockPersona`.
 */

import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios'
import { personaIdForHandle, personaTemplateById } from '@/features/personas'
import { addMockTemplateFromPersona } from '@/features/personaLibrary/services/templateMock'
import { mockDirectory, updateMockPersona } from './personaEditMock'

/** The server's refusal texts. */
export const PERSONA_LIFECYCLE_MESSAGES = {
  participantAccount: 'This persona is a participant\'s account and cannot be archived.',
  /** 409 on the cast toggle: a bound persona cannot be switched ON (#971). */
  castBound: 'This persona is a participant\'s account, so the AI cannot also post as it.',
  /** 409 on the cast toggle: an archived persona cannot be switched ON (#971). */
  castArchived: 'This persona is archived. Restore it before adding it to the AI cast.',
} as const

/** The persona the mock participant session posts as (`sessionResolver` mock): enrolled. */
const MOCK_PARTICIPANT_PERSONA_ID = personaIdForHandle('dreyes_fh')
let extraEnrolled: ReadonlySet<string> = new Set()

/** Test/dev: more persona ids that count as an active participant's account. */
export function setMockEnrolledPersonaIds(ids: readonly string[]): void {
  extraEnrolled = new Set(ids)
}

function refuse(config: InternalAxiosRequestConfig, status: number, data: unknown): Promise<never> {
  return Promise.reject(
    new AxiosError(
      `Request failed with status code ${status}`,
      AxiosError.ERR_BAD_REQUEST,
      config,
      null,
      {
        data,
        status,
        statusText: status === 404 ? 'Not Found' : status === 400 ? 'Bad Request' : 'Conflict',
        headers: {},
        config,
      },
    ),
  )
}

/** `.../staff/personas/{id}/{action}` -> `[id, action]`. */
function idAndAction(url: string | undefined): readonly [string, string] {
  const parts = (url ?? '').split('?')[0]?.split('/').filter(part => part !== '') ?? []
  const action = parts[parts.length - 1] ?? ''
  const id = parts[parts.length - 2] ?? ''
  try {
    return [decodeURIComponent(id), action]
  } catch {
    return [id, action]
  }
}

/** The `castable` member of a PUT body (axios hands the adapter a JSON string or an object). */
function readCastable(data: unknown): boolean | undefined {
  let body: unknown = data
  if (typeof data === 'string') {
    try {
      body = JSON.parse(data)
    } catch {
      return undefined
    }
  }
  if (typeof body !== 'object' || body === null) return undefined
  const value = (body as { castable?: unknown }).castable
  return typeof value === 'boolean' ? value : undefined
}

export const personaLifecycleMockAdapter: AxiosAdapter = async config => {
  const [id, action] = idAndAction(config.url)
  const current = mockDirectory().find(entry => entry.id === id)
  if (current === undefined) return refuse(config, 404, '')

  if (action === 'castable') {
    const castable = readCastable(config.data)
    if (castable === undefined) return refuse(config, 400, '')
    // Same value again: 200, nothing written (the server writes no audit either).
    if (current.castable === castable) {
      return { data: current, status: 200, statusText: 'OK', headers: {}, config }
    }
    // Only switching ON is refused (a bound or archived persona may always be taken OUT).
    if (castable) {
      if (id === MOCK_PARTICIPANT_PERSONA_ID || extraEnrolled.has(id)) {
        return refuse(config, 409, PERSONA_LIFECYCLE_MESSAGES.castBound)
      }
      if (current.archived === true) {
        return refuse(config, 409, PERSONA_LIFECYCLE_MESSAGES.castArchived)
      }
    }
    const next = { ...current, castable }
    updateMockPersona(next)
    return { data: next, status: 200, statusText: 'OK', headers: {}, config }
  }

  if (action === 'archive') {
    if (id === MOCK_PARTICIPANT_PERSONA_ID || extraEnrolled.has(id)) {
      return refuse(config, 409, PERSONA_LIFECYCLE_MESSAGES.participantAccount)
    }
    const archived = { ...current, archived: true }
    updateMockPersona(archived)
    return { data: archived, status: 200, statusText: 'OK', headers: {}, config }
  }
  if (action === 'restore') {
    const { archived, ...rest } = current
    void archived
    updateMockPersona(rest)
    return { data: rest, status: 200, statusText: 'OK', headers: {}, config }
  }
  if (action === 'save-to-library') {
    // The server's cast seeder writes the seed catalog's notes onto a seeded persona, so a seeded
    // persona has voice notes of its own; the mock reads them from the seed template.
    const voiceNotes = current.voiceNotes?.trim()
      ? current.voiceNotes
      : personaTemplateById(current.templateId)?.voiceNotes
    const result = addMockTemplateFromPersona({
      ...current,
      ...(voiceNotes !== undefined ? { voiceNotes } : {}),
    })
    if (!result.ok) return refuse(config, result.status, result.message)
    return { data: result.template, status: 201, statusText: 'Created', headers: {}, config }
  }
  return refuse(config, 404, '')
}

/**
 * features/personaLibrary/services/castService.ts
 * ---------------------------------------------------------------------------
 * The API seam for the organization persona CASTS and for seeding an exercise from one
 * (persona-management story 02, #54). STAFF world, pure service module: no React, no theme, no
 * telemetry (`useSeedFromCast` emits the one `steering_action`; cast library edits are outside any
 * exercise, so like templates they emit none).
 *
 *   GET   /api/staff/persona-casts                      list (archived last) (library read gate)
 *   GET   /api/staff/persona-casts/{id}                 cast + ordered members
 *   POST  /api/staff/persona-casts                      201 { name, description?, templateIds[] }
 *   PATCH /api/staff/persona-casts/{id}                 any of the three; templateIds replaces
 *   POST  /api/staff/persona-casts/{id}/archive | /restore
 *   POST  /api/staff/personas/seed-cast                 200 { created[], skipped[] }  (exercise)
 *
 * Failures reject with the `PersonaEditError` the other persona services use: a 400 / 409
 * sentence is shown VERBATIM (duplicate name 409, "Template {id} is not in this organization's
 * library.", the seed's lifecycle and archived-cast 409s); 401 / 403 / 404 / 5xx / network get
 * staff copy. Another organization's cast is a bare 404.
 *
 * Reads are tolerant: nulls are stripped and each object is rebuilt from known keys only; an
 * unreadable list or detail rejects as `malformed` rather than showing a half cast.
 *
 * Mock / live: `USE_MOCK_DATA` routes the same calls through `castMockAdapter`.
 */

import { USE_MOCK_DATA } from '@/core/config/mockData'
import { api } from '@/core/services/api'
import { isPersonaType, type AudienceBand } from '@/features/personas'
import {
  PersonaEditError,
  toPersonaEditError,
} from '@/features/controller/personaEdit/personaEditService'
import type {
  CastBody,
  CastDetail,
  CastMember,
  CastSummary,
  SeedResult,
} from '../types/cast'
import { castMockAdapter } from './castMock'

const BASE = '/staff/persona-casts'
const SEED_URL = '/staff/personas/seed-cast'
const TIMEOUT_MS = 30_000
const BANDS: readonly string[] = ['nano', 'micro', 'mid', 'large', 'mega']

export const CAST_ERROR_TEXT = {
  forbidden:
    'You are not allowed to change the persona library. Only an organization admin, or a planner '
    + 'on one of this organization\'s exercises, can.',
  notFound:
    'This cast was not found in your organization\'s library. It may have been removed; reload '
    + 'the library.',
  seedForbidden:
    'You are not allowed to seed personas in this exercise. Only a planner or controller '
    + 'assigned to it can, and a read-only session cannot.',
  seedNotFound:
    'This cast was not found in your organization\'s library. Reload the list and pick another.',
  rejectedFallback: 'The server rejected this cast.',
  malformed:
    'The server replied, but this console could not read the reply. Reload the library to '
    + 'confirm the change before trying again.',
  seedMalformed:
    'The server replied, but this console could not read the reply. Check the persona list '
    + 'before seeding again (a re-seed only adds what is missing).',
} as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Maps anything thrown by a cast call to a ready-to-show error. */
export function toCastError(failure: unknown, scope: 'library' | 'seed' = 'library'): PersonaEditError {
  const error = toPersonaEditError(failure)
  const status = error.status !== undefined ? { status: error.status } : {}
  if (error.kind === 'forbidden') {
    return new PersonaEditError(
      'forbidden',
      scope === 'seed' ? CAST_ERROR_TEXT.seedForbidden : CAST_ERROR_TEXT.forbidden,
      { ...status, cause: error },
    )
  }
  if (error.kind === 'notFound') {
    return new PersonaEditError(
      'notFound',
      scope === 'seed' ? CAST_ERROR_TEXT.seedNotFound : CAST_ERROR_TEXT.notFound,
      { ...status, cause: error },
    )
  }
  if (error.kind === 'rejected' && error.message === 'The server rejected this edit.') {
    return new PersonaEditError('rejected', CAST_ERROR_TEXT.rejectedFallback, {
      ...status,
      cause: error,
    })
  }
  return error
}

/** Reads one summary body, or `undefined` when it is not one. */
export function parseCastSummary(data: unknown): CastSummary | undefined {
  if (!isRecord(data)) return undefined
  const { id, name, description, memberCount, archived, archivedAt, updatedAt } = data
  if (typeof id !== 'string' || id === '') return undefined
  if (typeof name !== 'string' || name === '') return undefined
  if (typeof memberCount !== 'number' || !Number.isFinite(memberCount) || memberCount < 0) {
    return undefined
  }
  return {
    id,
    name,
    description: typeof description === 'string' ? description : '',
    memberCount,
    archived: archived === true || typeof archivedAt === 'string',
    ...(typeof updatedAt === 'string' ? { updatedAt } : {}),
  }
}

function parseMember(data: unknown): CastMember | undefined {
  if (!isRecord(data)) return undefined
  const { id, displayName, handle, personaType, audienceBand, archived, archivedAt } = data
  if (typeof id !== 'string' || id === '') return undefined
  if (typeof displayName !== 'string' || displayName === '') return undefined
  if (typeof handle !== 'string' || handle === '') return undefined
  if (!isPersonaType(personaType)) return undefined
  if (typeof audienceBand !== 'string' || !BANDS.includes(audienceBand)) return undefined
  return {
    id,
    displayName,
    handle: handle.replace(/^@/, ''),
    personaType,
    audienceBand: audienceBand as AudienceBand,
    archived: archived === true || typeof archivedAt === 'string',
  }
}

/** Reads a cast detail body (summary plus `members`), or `undefined`. */
export function parseCastDetail(data: unknown): CastDetail | undefined {
  const summary = parseCastSummary(
    isRecord(data) && data.memberCount === undefined && Array.isArray(data.members)
      ? { ...data, memberCount: data.members.length }
      : data,
  )
  if (summary === undefined || !isRecord(data) || !Array.isArray(data.members)) return undefined
  const members = data.members.map(parseMember)
  if (!members.every(member => member !== undefined)) return undefined
  return { ...summary, members: members as CastMember[] }
}

function parseSeedResult(data: unknown): SeedResult | undefined {
  if (!isRecord(data) || !Array.isArray(data.created) || !Array.isArray(data.skipped)) {
    return undefined
  }
  const created: SeedResult['created'][number][] = []
  for (const entry of data.created) {
    if (!isRecord(entry) || typeof entry.personaId !== 'string' || typeof entry.handle !== 'string'
      || typeof entry.displayName !== 'string') return undefined
    created.push({
      personaId: entry.personaId,
      handle: entry.handle.replace(/^@/, ''),
      displayName: entry.displayName,
    })
  }
  const skipped: SeedResult['skipped'][number][] = []
  for (const entry of data.skipped) {
    if (!isRecord(entry) || typeof entry.templateId !== 'string' || typeof entry.handle !== 'string'
      || typeof entry.reason !== 'string') return undefined
    skipped.push({
      templateId: entry.templateId,
      handle: entry.handle.replace(/^@/, ''),
      reason: entry.reason,
    })
  }
  return { created, skipped }
}

const itemUrl = (id: string) => `${BASE}/${encodeURIComponent(id)}`
const mockAdapter = USE_MOCK_DATA ? { adapter: castMockAdapter } : {}

async function request(
  method: 'get' | 'post' | 'patch',
  url: string,
  body?: unknown,
  scope: 'library' | 'seed' = 'library',
): Promise<unknown> {
  try {
    const response = await api.request<unknown>({
      method,
      url,
      ...(body !== undefined ? { data: body } : {}),
      headers: { 'Content-Type': 'application/json' },
      timeout: TIMEOUT_MS,
      ...mockAdapter,
    })
    return response.data
  } catch (failure) {
    throw toCastError(failure, scope)
  }
}

/** `GET` the casts (archived last). */
export async function listCasts(): Promise<CastSummary[]> {
  const data = await request('get', BASE)
  const parsed = Array.isArray(data) ? data.map(parseCastSummary) : undefined
  if (parsed === undefined || !parsed.every(cast => cast !== undefined)) {
    throw new PersonaEditError('malformed', CAST_ERROR_TEXT.malformed)
  }
  return parsed as CastSummary[]
}

async function detailOf(data: unknown, mayHaveSaved: boolean): Promise<CastDetail> {
  const detail = parseCastDetail(data)
  if (detail === undefined) {
    throw new PersonaEditError('malformed', CAST_ERROR_TEXT.malformed, { mayHaveSaved })
  }
  return detail
}

/** `GET` one cast with its ordered members. */
export async function getCast(id: string): Promise<CastDetail> {
  return detailOf(await request('get', itemUrl(id)), false)
}

/**
 * The write routes answer the cast (the contract fixes the routes, not whether the body carries
 * members), so a write reads the SUMMARY fields only and the caller refetches the list.
 */
async function summaryOf(data: unknown): Promise<CastSummary> {
  const summary = parseCastSummary(
    isRecord(data) && data.memberCount === undefined && Array.isArray(data.members)
      ? { ...data, memberCount: data.members.length }
      : data,
  )
  if (summary === undefined) {
    throw new PersonaEditError('malformed', CAST_ERROR_TEXT.malformed, { mayHaveSaved: true })
  }
  return summary
}

export async function createCast(body: CastBody): Promise<CastSummary> {
  return summaryOf(await request('post', BASE, body))
}

export async function patchCast(id: string, body: CastBody): Promise<CastSummary> {
  return summaryOf(await request('patch', itemUrl(id), body))
}

export async function archiveCast(id: string): Promise<CastSummary> {
  return summaryOf(await request('post', `${itemUrl(id)}/archive`))
}

export async function restoreCast(id: string): Promise<CastSummary> {
  return summaryOf(await request('post', `${itemUrl(id)}/restore`))
}

/**
 * Seeds the CURRENT exercise from a cast (build / staged only; adds missing personas only).
 * Rejects with the server's sentence for a lifecycle or archived-cast refusal.
 */
export async function seedFromCast(castId: string, includeInAiCast: boolean): Promise<SeedResult> {
  const data = await request('post', SEED_URL, { castId, includeInAiCast }, 'seed')
  const result = parseSeedResult(data)
  if (result === undefined) {
    throw new PersonaEditError('malformed', CAST_ERROR_TEXT.seedMalformed, { mayHaveSaved: true })
  }
  return result
}

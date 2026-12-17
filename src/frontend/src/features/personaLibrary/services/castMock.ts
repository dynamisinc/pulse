/**
 * features/personaLibrary/services/castMock.ts
 * ---------------------------------------------------------------------------
 * The MOCK adapter + in-memory store for the persona-cast routes and the seed route (persona-
 * management story 02, #54; docs/features/persona-management/02-casts-and-seeding.md "Build
 * decisions 2026-12-17 (Tom) and contract"). Dev/UAT-on-mock-data and tests ONLY: `castService`
 * routes through it only when `USE_MOCK_DATA` is true. It implements the contract's RULES so the
 * UI behaves the same in mock mode:
 *
 *   GET/POST /staff/persona-casts, GET/PATCH /{id}, POST /{id}/archive | /restore
 *   POST /staff/personas/seed-cast  { castId, includeInAiCast }
 *
 *   - name required, 1-80, unique per organization case-insensitively (archived included) -> 409
 *     `A cast named '{name}' already exists in this organization.`;
 *   - description <= 500; at most 200 members, each at most once, each a template of the
 *     organization -> 400 `Template {id} is not in this organization's library.`;
 *   - unknown field -> 400 naming the allowed fields; unknown cast -> bare 404;
 *   - list: archived last. Detail: ordered members as template summaries.
 *   - SEED: lifecycle not build/staged -> 409 (words below); archived cast -> 409; per member in
 *     order: archived template -> skipped "template archived"; handle already in the exercise
 *     (any persona, archived included) -> skipped "already in this exercise"; else the persona is
 *     created from the template and appended to the mock persona directory (so the Personas
 *     panel shows it after `invalidatePersonas()`). Add-missing-only: an existing persona is left
 *     exactly as it is. `includeInAiCast` sets `castable: true` on the created personas.
 *
 * The lifecycle comes from the mock scope's status (`getMockExerciseStatus`; the canned mock
 * status is `live`, so seeding is refused until a simulated lifecycle moves it).
 *
 * The 400 wordings for name / description / duplicates are ASSUMED (the contract fixes the
 * fields, not those texts); the console shows whatever sentence the server sends.
 */

import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios'
import { getMockExerciseStatus } from '@/core/exerciseContext/exerciseContextResolver'
import {
  PERSONA_TEMPLATES,
  personaIdForHandle,
  type AudienceBand,
  type StaffPersona,
} from '@/features/personas'
import {
  addToMockDirectory,
  initialsForDisplayName,
  mockDirectory,
} from '@/features/controller/personaEdit/personaEditMock'
import { echoSafe, mockTemplateById } from './templateMock'
import {
  SKIP_ALREADY_IN_EXERCISE,
  SKIP_TEMPLATE_ARCHIVED,
  type CastDetail,
  type CastMember,
  type CastSummary,
  type SeedResult,
} from '../types/cast'

export const CAST_NAME_MAX = 80
export const CAST_DESCRIPTION_MAX = 500
export const CAST_MEMBERS_MAX = 200
const SEED_TIME = '2026-01-01T00:00:00.000Z'
const FIELDS = 'name, description, templateIds'
const SEED_FIELDS = 'castId, includeInAiCast'

/** The server's refusal texts for the cast and seed routes. */
export const CAST_MESSAGES = {
  /** 409, verbatim from the contract. */
  nameTaken: (name: string) => `A cast named '${echoSafe(name)}' already exists in this organization.`,
  /** 400, verbatim from the contract. */
  templateNotInLibrary: (id: string) => `Template ${echoSafe(id)} is not in this organization's library.`,
  bodyNotObject: 'The request body must be a JSON object naming the fields to change.',
  unknownField: (field: string) => `Unknown field '${echoSafe(field)}'. Allowed fields: ${FIELDS}.`,
  nameRequired: 'name is required.',
  nameLength: `name must be 1 to ${CAST_NAME_MAX} characters.`,
  descriptionLength: `description must be at most ${CAST_DESCRIPTION_MAX} characters.`,
  templateIdsType: 'templateIds must be a list of template ids.',
  tooManyMembers: `A cast can hold at most ${CAST_MEMBERS_MAX} templates.`,
  duplicateMember: (id: string) => `Template ${echoSafe(id)} appears more than once in this cast.`,
  /** 409 on seed, verbatim from the contract. */
  seedLifecycle:
    'Casts can be seeded while the exercise is in build or staged. Once it is live, add personas '
    + 'one at a time with Create persona.',
  /** 409 on seed, verbatim from the contract. */
  seedArchivedCast: 'This cast is archived. Restore it before seeding.',
  seedBody: 'The request body must be a JSON object with castId and includeInAiCast.',
  unknownSeedField: (field: string) =>
    `Unknown field '${echoSafe(field)}'. Allowed fields: ${SEED_FIELDS}.`,
} as const

interface StoredCast {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly templateIds: readonly string[]
  readonly archived: boolean
  readonly updatedAt: string
}

function seedCasts(): StoredCast[] {
  return [{
    id: 'cast-mock-0001',
    name: 'Fairhaven baseline',
    description:
      'The Fairhaven water-arc population: utility, county EM, two outlets, a lookalike and '
      + 'a handful of citizens.',
    templateIds: PERSONA_TEMPLATES.map(template => template.id),
    archived: false,
    updatedAt: SEED_TIME,
  }]
}

let store: StoredCast[] = seedCasts()
let nextSerial = 2

/** Test/dev: restores the seed casts. */
export function resetMockCasts(): void {
  store = seedCasts()
  nextSerial = 2
}

/** The mock casts (read-only view; tests). */
export function mockCasts(): readonly StoredCast[] {
  return store
}

function summaryOf(cast: StoredCast): CastSummary {
  return {
    id: cast.id,
    name: cast.name,
    description: cast.description,
    memberCount: cast.templateIds.length,
    archived: cast.archived,
    updatedAt: cast.updatedAt,
  }
}

function detailOf(cast: StoredCast): CastDetail {
  const members: CastMember[] = []
  for (const templateId of cast.templateIds) {
    const template = mockTemplateById(templateId)
    if (template === undefined) continue
    members.push({
      id: template.id,
      displayName: template.displayName,
      handle: template.handle,
      personaType: template.personaType,
      audienceBand: template.audienceBand,
      archived: template.archived,
    })
  }
  return { ...summaryOf(cast), members }
}

function respond(config: InternalAxiosRequestConfig, status: number, data: unknown) {
  return { data, status, statusText: status === 201 ? 'Created' : 'OK', headers: {}, config }
}

function refuse(config: InternalAxiosRequestConfig, status: number, data: unknown): Promise<never> {
  return Promise.reject(
    new AxiosError(
      `Request failed with status code ${status}`,
      AxiosError.ERR_BAD_REQUEST,
      config,
      null,
      { data, status, statusText: status === 404 ? 'Not Found' : 'Error', headers: {}, config },
    ),
  )
}

function parseJson(raw: unknown): unknown {
  try {
    return JSON.parse(typeof raw === 'string' ? raw : '')
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type Parsed =
  | {
    readonly ok: true
    readonly name?: string
    readonly description?: string
    readonly templateIds?: string[]
  }
  | { readonly ok: false; readonly message: string }

function parseCastBody(body: unknown, creating: boolean): Parsed {
  if (!isRecord(body)) return { ok: false, message: CAST_MESSAGES.bodyNotObject }
  for (const key of Object.keys(body)) {
    if (!['name', 'description', 'templateIds'].includes(key)) {
      return { ok: false, message: CAST_MESSAGES.unknownField(key) }
    }
  }
  let name: string | undefined
  if (body.name !== undefined) {
    if (typeof body.name !== 'string') return { ok: false, message: CAST_MESSAGES.nameLength }
    name = body.name.trim()
    if (name === '') return { ok: false, message: CAST_MESSAGES.nameRequired }
    if (name.length > CAST_NAME_MAX) return { ok: false, message: CAST_MESSAGES.nameLength }
  } else if (creating) {
    return { ok: false, message: CAST_MESSAGES.nameRequired }
  }
  let description: string | undefined
  if (body.description !== undefined && body.description !== null) {
    if (typeof body.description !== 'string' || body.description.trim().length > CAST_DESCRIPTION_MAX) {
      return { ok: false, message: CAST_MESSAGES.descriptionLength }
    }
    description = body.description.trim()
  } else if (body.description === null) {
    description = ''
  }
  let templateIds: string[] | undefined
  if (body.templateIds !== undefined) {
    if (!Array.isArray(body.templateIds) || !body.templateIds.every(id => typeof id === 'string')) {
      return { ok: false, message: CAST_MESSAGES.templateIdsType }
    }
    templateIds = body.templateIds as string[]
    if (templateIds.length > CAST_MEMBERS_MAX) {
      return { ok: false, message: CAST_MESSAGES.tooManyMembers }
    }
    const seen = new Set<string>()
    for (const id of templateIds) {
      if (mockTemplateById(id) === undefined) {
        return { ok: false, message: CAST_MESSAGES.templateNotInLibrary(id) }
      }
      if (seen.has(id)) return { ok: false, message: CAST_MESSAGES.duplicateMember(id) }
      seen.add(id)
    }
  }
  return {
    ok: true,
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(templateIds !== undefined ? { templateIds } : {}),
  }
}

function nameTaken(name: string, exceptId?: string): boolean {
  const lowered = name.toLowerCase()
  return store.some(cast => cast.id !== exceptId && cast.name.toLowerCase() === lowered)
}

const BAND_BASE: Record<AudienceBand, number> = {
  nano: 450, micro: 4800, mid: 46000, large: 220000, mega: 1500000,
}
const AVATAR_COLORS = ['#1d4ed8', '#047857', '#b45309', '#7c3aed', '#be123c', '#0e7490']

function colorFor(handle: string): string {
  let hash = 0
  for (const char of handle.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return AVATAR_COLORS[hash % AVATAR_COLORS.length] ?? '#475569'
}

/** Builds the exercise persona a template seeds (the mock twin of `PersonaCreateService`). */
function personaFromTemplate(
  template: NonNullable<ReturnType<typeof mockTemplateById>>,
  castable: boolean,
): StaffPersona {
  const magnitude = BAND_BASE[template.audienceBand]
  return {
    id: personaIdForHandle(template.handle),
    exerciseId: mockDirectory()[0]?.exerciseId ?? 'ex-mock-0001',
    templateId: template.id,
    displayName: template.displayName,
    handle: template.handle,
    kind: template.kind,
    personaType: template.personaType,
    verified: template.verified,
    avatarColor: colorFor(template.handle),
    initials: initialsForDisplayName(template.displayName),
    audienceBand: template.audienceBand,
    followerCount: magnitude,
    audienceMagnitude: magnitude,
    followingCount: 0,
    joinedAt: SEED_TIME,
    createdByStaff: true,
    castable,
    ...(template.bio !== undefined ? { bio: template.bio } : {}),
    ...(template.voiceNotes !== '' ? { voiceNotes: template.voiceNotes } : {}),
    ...(template.backstory !== undefined ? { backstory: template.backstory } : {}),
    ...(template.avatar?.url !== undefined ? { avatarUrl: template.avatar.url } : {}),
  }
}

function seed(config: InternalAxiosRequestConfig): Promise<never> | ReturnType<typeof respond> {
  const body = parseJson(config.data)
  if (!isRecord(body)) return refuse(config, 400, CAST_MESSAGES.seedBody)
  for (const key of Object.keys(body)) {
    if (key !== 'castId' && key !== 'includeInAiCast') {
      return refuse(config, 400, CAST_MESSAGES.unknownSeedField(key))
    }
  }
  if (typeof body.castId !== 'string' || body.castId === '') {
    return refuse(config, 400, CAST_MESSAGES.seedBody)
  }
  const includeInAiCast = body.includeInAiCast === true
  const status = getMockExerciseStatus()
  if (status !== 'build' && status !== 'staged') {
    return refuse(config, 409, CAST_MESSAGES.seedLifecycle)
  }
  const cast = store.find(candidate => candidate.id === body.castId)
  if (cast === undefined) return refuse(config, 404, '')
  if (cast.archived) return refuse(config, 409, CAST_MESSAGES.seedArchivedCast)

  const result: { created: SeedResult['created'][number][]; skipped: SeedResult['skipped'][number][] } =
    { created: [], skipped: [] }
  for (const templateId of cast.templateIds) {
    const template = mockTemplateById(templateId)
    if (template === undefined) continue
    if (template.archived) {
      result.skipped.push({ templateId, handle: template.handle, reason: SKIP_TEMPLATE_ARCHIVED })
      continue
    }
    const lowered = template.handle.toLowerCase()
    if (mockDirectory().some(persona => persona.handle.toLowerCase() === lowered)) {
      result.skipped.push({ templateId, handle: template.handle, reason: SKIP_ALREADY_IN_EXERCISE })
      continue
    }
    const persona = personaFromTemplate(template, includeInAiCast)
    addToMockDirectory(persona)
    result.created.push({
      personaId: persona.id,
      handle: persona.handle,
      displayName: persona.displayName,
    })
  }
  return respond(config, 200, result)
}

export const castMockAdapter: AxiosAdapter = async config => {
  const method = (config.method ?? 'get').toLowerCase()
  const path = (config.url ?? '').split('?')[0] ?? ''

  if (path.endsWith('/personas/seed-cast')) {
    return method === 'post' ? seed(config) : refuse(config, 404, '')
  }

  const at = path.indexOf('/persona-casts')
  const segments = (at < 0 ? '' : path.slice(at + '/persona-casts'.length))
    .split('/').filter(part => part !== '')
  const id = segments[0] === undefined ? undefined : decodeURIComponent(segments[0])
  const action = segments[1]

  if (id === undefined) {
    if (method === 'get') {
      const ordered = [...store.filter(c => !c.archived), ...store.filter(c => c.archived)]
      return respond(config, 200, ordered.map(summaryOf))
    }
    if (method === 'post') {
      const parsed = parseCastBody(parseJson(config.data), true)
      if (!parsed.ok) return refuse(config, 400, parsed.message)
      const name = parsed.name ?? ''
      if (nameTaken(name)) return refuse(config, 409, CAST_MESSAGES.nameTaken(name))
      const created: StoredCast = {
        id: `cast-mock-${String(nextSerial).padStart(4, '0')}`,
        name,
        description: parsed.description ?? '',
        templateIds: parsed.templateIds ?? [],
        archived: false,
        updatedAt: SEED_TIME,
      }
      nextSerial += 1
      store = [...store, created]
      return respond(config, 201, detailOf(created))
    }
    return refuse(config, 404, '')
  }

  const current = store.find(cast => cast.id === id)
  if (current === undefined) return refuse(config, 404, '')

  if (action === undefined && method === 'get') return respond(config, 200, detailOf(current))
  if (action === undefined && method === 'patch') {
    const parsed = parseCastBody(parseJson(config.data), false)
    if (!parsed.ok) return refuse(config, 400, parsed.message)
    if (parsed.name !== undefined && nameTaken(parsed.name, id)) {
      return refuse(config, 409, CAST_MESSAGES.nameTaken(parsed.name))
    }
    const updated: StoredCast = {
      ...current,
      name: parsed.name ?? current.name,
      description: parsed.description ?? current.description,
      templateIds: parsed.templateIds ?? current.templateIds,
    }
    store = store.map(cast => (cast.id === id ? updated : cast))
    return respond(config, 200, detailOf(updated))
  }
  if ((action === 'archive' || action === 'restore') && method === 'post') {
    const updated = { ...current, archived: action === 'archive' }
    store = store.map(cast => (cast.id === id ? updated : cast))
    return respond(config, 200, detailOf(updated))
  }
  return refuse(config, 404, '')
}

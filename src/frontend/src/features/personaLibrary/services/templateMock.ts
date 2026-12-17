/**
 * features/personaLibrary/services/templateMock.ts
 * ---------------------------------------------------------------------------
 * The MOCK adapter + in-memory store for the persona-template routes (persona-management story
 * 01, #53; docs/features/persona-management/01-persona-templates.md "Build decisions 2026-12-16
 * (Tom) and contract"). Dev/UAT-on-mock-data and tests ONLY: `templateService` routes through it
 * only when `USE_MOCK_DATA` is true.
 *
 *   GET   /staff/persona-templates?includeArchived=false   list (archived omitted by default)
 *   POST  /staff/persona-templates                         201 the template
 *   PATCH /staff/persona-templates/{id}                    merge-patch, 200 the template
 *   POST  /staff/persona-templates/{id}/clone              201 the copy (archived source allowed)
 *   POST  /staff/persona-templates/{id}/archive | /restore 200 (idempotent)
 *
 * Avatars (persona-management story 05, #57): `avatarLibraryId` (a bundled-library id) or
 * `avatarOrganizationMediaId` (an id from `POST /staff/persona-templates/avatar`) on create /
 * patch; `null` clears; the template answers `avatar: { source, libraryId?, mediaId?, url }`. The
 * 400 texts are the server's: "Unknown avatar library item: {id}." and "That image does not
 * belong to this organization's library."
 *
 * The EXACT texts the console shows verbatim (`TEMPLATE_MESSAGES`, pinned by a test):
 *   409  `"@{handle} is already used in this organization's library."` (case-insensitive, archived
 *        templates included) on create, patch (and save-to-library);
 *   404  an unknown id, with an empty body (another org's id reads the same).
 * The 400 sentences are ASSUMED wording (the contract fixes the fields, not the texts); the
 * console shows whatever sentence the server sends, so a different live wording changes nothing.
 *
 * Clone appends `_copy` (then `_copy2`, ...): the base is CUT so the result stays <= 30 characters
 * (handles are ASCII, so cutting is safe here). The copy is active and keeps every field.
 *
 * The store is seeded from the Fairhaven seed library (`PERSONA_TEMPLATES`); `resetMockTemplates`
 * restores it (tests). `addMockTemplateFromPersona` is the one other writer: the persona
 * "Save to library" route lives in `personaEdit` and builds its template here.
 */

import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios'
import {
  PERSONA_TEMPLATES,
  isPersonaType,
  type AudienceBand,
  type PersonaLibraryTemplate,
  type PersonaType,
  type TemplateAvatar,
} from '@/features/personas'
import { sanitizeText } from '@/features/social/services/sanitize'
import { mockAvatarLibraryItem } from '@/features/controller/avatarLibrary/avatarLibraryMock'

const HANDLE_PATTERN = /^[A-Za-z0-9_]{1,30}$/
const BANDS: readonly AudienceBand[] = ['nano', 'micro', 'mid', 'large', 'mega']
const ORG_KIND: readonly PersonaType[] = ['agency', 'news-outlet', 'weather-scientific', 'business']
const SEED_TIME = '2026-01-01T00:00:00.000Z'
export const TEMPLATE_HANDLE_MAX = 30
export const VOICE_NOTES_PLACEHOLDER = '(none yet)'

/** The server's refusal texts for the template routes. */
export const TEMPLATE_MESSAGES = {
  /** 409 - verbatim from the contract. */
  handleTaken: (handle: string) => `@${handle} is already used in this organization's library.`,
  /** Create body (`PersonaTemplateMessages.CreateBodyNotObject`). */
  createBodyNotObject:
    'The request body must be a JSON object with displayName, handle, personaType and voiceNotes.',
  /** Patch body (`PersonaAdminMessages.BodyNotObject`, shared with the persona merge-patch). */
  patchBodyNotObject:
    'The request body must be a JSON object naming the fields to change (JSON merge-patch).',
  displayNameRequired: 'displayName is required.',
  displayNameLength: 'displayName must be 1 to 100 characters.',
  handleRequired: 'handle is required.',
  handleFormat:
    'handle must be 1 to 30 letters, digits or underscores (A-Z, a-z, 0-9, _), optionally starting with @.',
  personaType:
    'personaType must be one of: agency, bad-actor, business, citizen, influencer, news-outlet, '
    + 'weather-scientific.',
  audienceBand: 'audienceBand must be one of: nano, micro, mid, large, mega.',
  verified: 'verified must be true or false.',
  bioTooLong: 'bio must be at most 512 characters.',
  voiceNotesRequired: 'voiceNotes is required and must not be blank.',
  /** Save to library, no voice notes of its own (`SaveToLibraryNeedsVoiceNotes`). */
  saveHandleDoesNotFit: (handle: string) =>
    `This persona's handle @${handle} doesn't fit the library's handle rule `
    + '(1 to 30 letters, digits or underscores). Create the template by hand instead.',
  saveTypeDoesNotFit:
    'This persona\'s type can\'t be used in the library. Create the template by hand instead.',
  saveNeedsVoiceNotes:
    'This persona has no voice notes yet. Add voice notes before saving it to the library.',
  voiceNotesTooLong: 'voiceNotes must be at most 4000 characters.',
  backstoryTooLong: 'backstory must be at most 4000 characters.',
  unknownField: (field: string) =>
    `Unknown field '${field}'. Allowed fields: displayName, handle, personaType, audienceBand, `
    + 'verified, bio, voiceNotes, backstory, avatarLibraryId, avatarOrganizationMediaId.',
  /** `{id}` is the request's library id, trimmed and echo-safe like the server's `EchoSafe`. */
  unknownLibraryAvatar: (id: string) => `Unknown avatar library item: ${echoSafe(id)}.`,
  /** An organization media id that is unknown or another organization's. */
  foreignAvatarMedia: 'That image does not belong to this organization\'s library.',
  /** Assumed wording: the contract says at most one avatar source is set. */
  avatarBoth: 'Send either avatarLibraryId or avatarOrganizationMediaId, not both.',
  /** The server's `OrganizationMediaService` texts for the avatar upload's multipart body. */
  avatarImageRequired: "A 'file' part is required.",
  avatarNotMultipart: "The request must be multipart/form-data with a 'file' part.",
  avatarTooManyFiles: "Exactly one 'file' part is allowed.",
} as const

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

const MAX_ECHOED_LENGTH = 64
const RAW_LENGTH_FACTOR = 4

/** Cuts at `max` UTF-16 units, one fewer when that would split a surrogate pair. */
function truncateAtCharBoundary(text: string, max: number): string {
  if (text.length <= max) return text
  const last = text.charCodeAt(max - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)
}

/**
 * Mirrors the server's `PersonaProfilePatchParser.EchoSafe`: cut to 4x the cap before stripping
 * markup (bounded work), strip markup, cap at 64 UTF-16 units without splitting a surrogate pair;
 * a cut value ends with an ellipsis.
 */
export function echoSafe(name: string): string {
  const preCap = MAX_ECHOED_LENGTH * RAW_LENGTH_FACTOR
  let cut = name.length > preCap
  let stripped = sanitizeText(cut ? truncateAtCharBoundary(name, preCap) : name)
  if (stripped.length > MAX_ECHOED_LENGTH) {
    stripped = truncateAtCharBoundary(stripped, MAX_ECHOED_LENGTH)
    cut = true
  }
  return cut ? `${stripped}…` : stripped
}

function seedTemplates(): PersonaLibraryTemplate[] {
  return PERSONA_TEMPLATES.map(template => ({
    id: template.id,
    displayName: template.displayName,
    handle: template.handle,
    kind: template.kind,
    personaType: template.personaType,
    verified: template.verified,
    audienceBand: template.audienceBand,
    ...(template.bio !== undefined ? { bio: template.bio } : {}),
    voiceNotes: template.voiceNotes,
    ...(template.backstory !== undefined ? { backstory: template.backstory } : {}),
    archived: false,
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
  }))
}

let store: PersonaLibraryTemplate[] = seedTemplates()
let nextSerial = 1
/** Organization media uploaded this session: id -> read URL. */
const orgMedia = new Map<string, string>()
let nextMediaSerial = 1

/** The mock library (read-only view). */
export function mockTemplates(): readonly PersonaLibraryTemplate[] {
  return store
}

export function mockTemplateById(id: string): PersonaLibraryTemplate | undefined {
  return store.find(template => template.id === id)
}

/** Test/dev: restores the seed library. */
export function resetMockTemplates(): void {
  store = seedTemplates()
  nextSerial = 1
  orgMedia.clear()
  nextMediaSerial = 1
}

/** True when `handle` (any case) is used by a template, archived ones included. */
export function mockTemplateHandleTaken(handle: string, exceptId?: string): boolean {
  const lowered = handle.toLowerCase()
  return store.some(
    template => template.id !== exceptId && template.handle.toLowerCase() === lowered,
  )
}

function newId(): string {
  const id = `tmpl-mock-${String(nextSerial).padStart(4, '0')}`
  nextSerial += 1
  return id
}

function kindFor(type: PersonaType): 'human' | 'org' {
  return ORG_KIND.includes(type) ? 'org' : 'human'
}

/**
 * Persona "Save to library" (`POST /staff/personas/{id}/save-to-library`): a new template built
 * from the persona. Returns the template, or the 409 text when the handle is taken in the library.
 */
export function addMockTemplateFromPersona(persona: {
  readonly displayName: string
  readonly handle: string
  readonly personaType: PersonaType
  readonly verified: boolean
  readonly audienceBand: AudienceBand
  readonly bio?: string
  readonly voiceNotes?: string
  readonly backstory?: string
}): { readonly ok: true; readonly template: PersonaLibraryTemplate }
  | { readonly ok: false; readonly status: 400 | 409; readonly message: string } {
  // 400: a persona with no voice notes of its own cannot become a template (they are required).
  if (!persona.voiceNotes?.trim()) {
    return { ok: false, status: 400, message: TEMPLATE_MESSAGES.saveNeedsVoiceNotes }
  }
  // 400: the template handle / type rules, with the save-to-library texts (not a create's).
  if (!HANDLE_PATTERN.test(persona.handle)) {
    const message = TEMPLATE_MESSAGES.saveHandleDoesNotFit(persona.handle)
    return { ok: false, status: 400, message }
  }
  if (!isPersonaType(persona.personaType)) {
    return { ok: false, status: 400, message: TEMPLATE_MESSAGES.saveTypeDoesNotFit }
  }
  if (mockTemplateHandleTaken(persona.handle)) {
    return { ok: false, status: 409, message: TEMPLATE_MESSAGES.handleTaken(persona.handle) }
  }
  const template: PersonaLibraryTemplate = {
    id: newId(),
    displayName: persona.displayName,
    handle: persona.handle,
    kind: kindFor(persona.personaType),
    personaType: persona.personaType,
    verified: persona.verified,
    audienceBand: persona.audienceBand,
    ...(persona.bio !== undefined ? { bio: persona.bio } : {}),
    voiceNotes: persona.voiceNotes ?? VOICE_NOTES_PLACEHOLDER,
    ...(persona.backstory !== undefined ? { backstory: persona.backstory } : {}),
    archived: false,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  }
  store = [...store, template]
  return { ok: true, template }
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

function respond(
  config: InternalAxiosRequestConfig,
  status: number,
  data: unknown,
): Awaited<ReturnType<AxiosAdapter>> {
  return { data, status, statusText: status === 201 ? 'Created' : 'OK', headers: {}, config }
}

function refuse(
  config: InternalAxiosRequestConfig,
  status: number,
  data: unknown,
): Promise<never> {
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

type Failure = { readonly ok: false; readonly message: string }

interface ParsedFields {
  displayName?: string
  handle?: string
  personaType?: PersonaType
  audienceBand?: AudienceBand
  verified?: boolean
  bio?: string | null
  voiceNotes?: string
  backstory?: string | null
  /** `null` clears; a value replaces. */
  avatar?: TemplateAvatar | null
}

const FIELDS: readonly string[] = [
  'displayName', 'handle', 'personaType', 'audienceBand', 'verified', 'bio', 'voiceNotes', 'backstory',
  'avatarLibraryId', 'avatarOrganizationMediaId',
]

function cleaned(value: string): string {
  return sanitizeText(value).trim()
}

/** Validates the members the body names (create requires some; patch accepts any subset). */
function parseFields(
  body: unknown,
  isCreate: boolean,
): { readonly ok: true; readonly fields: ParsedFields } | Failure {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return {
      ok: false,
      message: isCreate
        ? TEMPLATE_MESSAGES.createBodyNotObject
        : TEMPLATE_MESSAGES.patchBodyNotObject,
    }
  }
  const record = body as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!FIELDS.includes(key)) return { ok: false, message: TEMPLATE_MESSAGES.unknownField(key) }
  }
  const fields: ParsedFields = {}
  if ('displayName' in record || isCreate) {
    const value = record.displayName
    if (typeof value !== 'string' || cleaned(value) === '') {
      return { ok: false, message: TEMPLATE_MESSAGES.displayNameRequired }
    }
    if (Array.from(cleaned(value)).length > 100) {
      return { ok: false, message: TEMPLATE_MESSAGES.displayNameLength }
    }
    fields.displayName = cleaned(value)
  }
  if ('handle' in record || isCreate) {
    const value = record.handle
    if (typeof value !== 'string' || value.trim() === '') {
      return { ok: false, message: TEMPLATE_MESSAGES.handleRequired }
    }
    const handle = value.trim().replace(/^@/, '')
    if (!HANDLE_PATTERN.test(handle)) return { ok: false, message: TEMPLATE_MESSAGES.handleFormat }
    fields.handle = handle
  }
  if ('personaType' in record || isCreate) {
    if (!isPersonaType(record.personaType)) {
      return { ok: false, message: TEMPLATE_MESSAGES.personaType }
    }
    fields.personaType = record.personaType
  }
  if ('audienceBand' in record && record.audienceBand !== null) {
    const band = BANDS.find(candidate => candidate === record.audienceBand)
    if (band === undefined) return { ok: false, message: TEMPLATE_MESSAGES.audienceBand }
    fields.audienceBand = band
  }
  if ('verified' in record && record.verified !== null) {
    if (typeof record.verified !== 'boolean') return { ok: false, message: TEMPLATE_MESSAGES.verified }
    fields.verified = record.verified
  }
  if ('bio' in record) {
    const value = record.bio
    if (value === null) fields.bio = null
    else if (typeof value !== 'string') return { ok: false, message: TEMPLATE_MESSAGES.bioTooLong }
    else if (Array.from(cleaned(value)).length > 512) {
      return { ok: false, message: TEMPLATE_MESSAGES.bioTooLong }
    } else fields.bio = cleaned(value) === '' ? null : cleaned(value)
  }
  if ('voiceNotes' in record || isCreate) {
    const value = record.voiceNotes
    if (typeof value !== 'string' || cleaned(value) === '') {
      return { ok: false, message: TEMPLATE_MESSAGES.voiceNotesRequired }
    }
    if (Array.from(cleaned(value)).length > 4000) {
      return { ok: false, message: TEMPLATE_MESSAGES.voiceNotesTooLong }
    }
    fields.voiceNotes = cleaned(value)
  }
  if ('backstory' in record) {
    const value = record.backstory
    if (value === null) fields.backstory = null
    else if (typeof value !== 'string') return { ok: false, message: TEMPLATE_MESSAGES.backstoryTooLong }
    else if (Array.from(cleaned(value)).length > 4000) {
      return { ok: false, message: TEMPLATE_MESSAGES.backstoryTooLong }
    } else fields.backstory = cleaned(value) === '' ? null : cleaned(value)
  }
  const avatar = parseAvatarFields(record)
  if (!avatar.ok) return avatar
  if (avatar.avatar !== undefined) fields.avatar = avatar.avatar
  return { ok: true, fields }
}

/** The avatar members of a body: a value wins; an explicit `null` (and nothing set) clears. */
function parseAvatarFields(
  record: Record<string, unknown>,
): { readonly ok: true; readonly avatar: TemplateAvatar | null | undefined } | Failure {
  const library = record.avatarLibraryId
  const media = record.avatarOrganizationMediaId
  // The server trims the id; a blank one clears (like null).
  const libraryTrimmed = typeof library === 'string' ? library.trim() : undefined
  const libraryGiven = libraryTrimmed !== undefined && libraryTrimmed.length > 0
  const mediaGiven = typeof media === 'string'
  if (libraryGiven && mediaGiven) return { ok: false, message: TEMPLATE_MESSAGES.avatarBoth }
  if (libraryGiven) {
    const item = mockAvatarLibraryItem(libraryTrimmed)
    if (item === undefined) {
      return { ok: false, message: TEMPLATE_MESSAGES.unknownLibraryAvatar(libraryTrimmed) }
    }
    return { ok: true, avatar: { source: 'library', libraryId: item.id, url: item.url } }
  }
  if (mediaGiven) {
    const url = orgMedia.get(media)
    if (url === undefined) return { ok: false, message: TEMPLATE_MESSAGES.foreignAvatarMedia }
    return { ok: true, avatar: { source: 'upload', mediaId: media, url } }
  }
  if (library === null || libraryTrimmed === '' || media === null) return { ok: true, avatar: null }
  return { ok: true, avatar: undefined }
}

function parseJson(raw: unknown): unknown {
  try {
    return JSON.parse(typeof raw === 'string' ? raw : '')
  } catch {
    return undefined
  }
}

/** The path after `/staff/persona-templates`: `''`, `'/{id}'` or `'/{id}/{action}'`. */
function tail(url: string | undefined): string {
  const path = (url ?? '').split('?')[0] ?? ''
  const at = path.indexOf('/persona-templates')
  return at < 0 ? '' : path.slice(at + '/persona-templates'.length)
}

function cloneHandle(source: string): string {
  for (let attempt = 1; attempt < 1000; attempt += 1) {
    const suffix = attempt === 1 ? '_copy' : `_copy${attempt}`
    const candidate = `${source.slice(0, TEMPLATE_HANDLE_MAX - suffix.length)}${suffix}`
    if (!mockTemplateHandleTaken(candidate)) return candidate
  }
  return `${source.slice(0, 20)}_copy${nextSerial}`
}

/** Applies the parsed fields to a template; `null` removes bio / backstory. */
function applyFields(
  current: PersonaLibraryTemplate,
  fields: ParsedFields,
): PersonaLibraryTemplate {
  const { bio, backstory, ...rest } = current
  const nextBio = fields.bio === undefined ? bio : (fields.bio ?? undefined)
  const nextBackstory = fields.backstory === undefined ? backstory : (fields.backstory ?? undefined)
  const personaType = fields.personaType ?? current.personaType
  const { avatar: currentAvatar, ...withoutAvatar } = rest
  const nextAvatar = fields.avatar === undefined ? currentAvatar : (fields.avatar ?? undefined)
  return {
    ...withoutAvatar,
    ...(nextAvatar !== undefined ? { avatar: nextAvatar } : {}),
    displayName: fields.displayName ?? current.displayName,
    handle: fields.handle ?? current.handle,
    personaType,
    kind: kindFor(personaType),
    audienceBand: fields.audienceBand ?? current.audienceBand,
    verified: fields.verified ?? current.verified,
    voiceNotes: fields.voiceNotes ?? current.voiceNotes,
    ...(nextBio !== undefined ? { bio: nextBio } : {}),
    ...(nextBackstory !== undefined ? { backstory: nextBackstory } : {}),
    updatedAt: new Date(0).toISOString(),
  }
}

export const templateMockAdapter: AxiosAdapter = async config => {
  const method = (config.method ?? 'get').toLowerCase()
  const rest = tail(config.url)
  const segments = rest.split('/').filter(part => part !== '')
  const id = segments[0] === undefined ? undefined : decodeURIComponent(segments[0])
  const action = segments[1]

  // POST /persona-templates/avatar: an organization-level avatar upload (story 05, #57).
  if (id === 'avatar' && action === undefined && method === 'post') {
    const form = config.data
    if (!(form instanceof FormData)) {
      return refuse(config, 400, TEMPLATE_MESSAGES.avatarNotMultipart)
    }
    if (form.getAll('file').length > 1) {
      return refuse(config, 400, TEMPLATE_MESSAGES.avatarTooManyFiles)
    }
    const file = form.get('file')
    if (!(file instanceof Blob)) return refuse(config, 400, TEMPLATE_MESSAGES.avatarImageRequired)
    const mediaId = `org-media-mock-${String(nextMediaSerial).padStart(4, '0')}`
    nextMediaSerial += 1
    const url = typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(file)
      : '/mock-media/photos/water-plant.svg'
    orgMedia.set(mediaId, url)
    return respond(config, 201, { id: mediaId, url })
  }

  if (id === undefined) {
    if (method === 'get') {
      const includeArchived = (config.params as { includeArchived?: unknown } | undefined)
        ?.includeArchived === true
      return respond(
        config,
        200,
        store.filter(template => includeArchived || !template.archived),
      )
    }
    if (method === 'post') {
      const body = parseJson(config.data)
      const parsed = parseFields(body, true)
      if (!parsed.ok) return refuse(config, 400, parsed.message)
      const { fields } = parsed
      const handle = fields.handle ?? ''
      if (mockTemplateHandleTaken(handle)) {
        return refuse(config, 409, TEMPLATE_MESSAGES.handleTaken(handle))
      }
      const type = fields.personaType ?? 'citizen'
      const created: PersonaLibraryTemplate = {
        id: newId(),
        displayName: fields.displayName ?? '',
        handle,
        kind: kindFor(type),
        personaType: type,
        verified: fields.verified ?? false,
        audienceBand: fields.audienceBand ?? 'nano',
        ...(fields.bio ? { bio: fields.bio } : {}),
        voiceNotes: fields.voiceNotes ?? VOICE_NOTES_PLACEHOLDER,
        ...(fields.backstory ? { backstory: fields.backstory } : {}),
        ...(fields.avatar ? { avatar: fields.avatar } : {}),
        archived: false,
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
      }
      store = [...store, created]
      return respond(config, 201, created)
    }
    return refuse(config, 404, '')
  }

  const current = mockTemplateById(id)
  if (current === undefined) return refuse(config, 404, '')

  if (action === undefined && method === 'patch') {
    const parsed = parseFields(parseJson(config.data), false)
    if (!parsed.ok) return refuse(config, 400, parsed.message)
    if (parsed.fields.handle !== undefined && mockTemplateHandleTaken(parsed.fields.handle, id)) {
      return refuse(config, 409, TEMPLATE_MESSAGES.handleTaken(parsed.fields.handle))
    }
    const updated = applyFields(current, parsed.fields)
    store = store.map(template => (template.id === id ? updated : template))
    return respond(config, 200, updated)
  }
  if (action === 'clone' && method === 'post') {
    const copy: PersonaLibraryTemplate = {
      ...current,
      id: newId(),
      handle: cloneHandle(current.handle),
      archived: false,
    }
    store = [...store, copy]
    return respond(config, 201, copy)
  }
  if ((action === 'archive' || action === 'restore') && method === 'post') {
    const updated = { ...current, archived: action === 'archive' }
    store = store.map(template => (template.id === id ? updated : template))
    return respond(config, 200, updated)
  }
  return refuse(config, 404, '')
}

/**
 * features/controller/personaEdit/personaCreateMock.ts
 * ---------------------------------------------------------------------------
 * The MOCK adapter for `POST /api/staff/personas` (persona-management story 03 / persona-operation
 * story 05, #55). Dev/UAT-on-mock-data and tests ONLY — `personaCreateService` routes through it
 * only when `USE_MOCK_DATA` is true.
 *
 * It follows the contract in docs/features/persona-management/03-*.md ("Build decisions
 * 2026-12-16"), including the EXACT texts the console shows verbatim:
 *   409  `"@{handle} is already used in this exercise."` — a case-insensitive duplicate;
 *   400  a plain sentence for an invalid body (unknown property, bad handle, bad name/type/band,
 *        an avatar that is not an image).
 * A success ADDS the persona to the mock persona directory (`SEEDED_PERSONAS`, the one array
 * every mock read re-reads), so after `invalidatePersonas()` the staff picker, the settings list
 * and the participant author lookup all show it. Like the server it writes `createdByStaff: true`,
 * a derived colour/initials, the band's follower count, and never casts it for the AI (the cast
 * is a server concept; nothing to model here). The persona is never voiced by the engine.
 *
 * The directory is written only through `personaEditMock` (`addToMockDirectory`), whose
 * `resetMockPersonaEdits` also removes every persona added here.
 */

import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios'
import { getMockMediaAsset } from '@/core/media'
import { mockTemplateById } from '@/features/personaLibrary/services/templateMock'
import {
  personaIdForHandle,
  type AudienceBand,
  type StaffPersona,
} from '@/features/personas'
import { sanitizeText } from '@/features/social/services/sanitize'
import { handleProblem, normalizeHandle } from './handleRule'
import { AUDIENCE_BAND_OPTIONS, typeOption } from './personaCreateForm'
import {
  PERSONA_ADMIN_MESSAGES,
  addToMockDirectory,
  initialsForDisplayName,
  mockDirectory,
  mockHandleTaken,
} from './personaEditMock'
import {
  hasBidiOverride,
  hasControlCharacter,
  hasLoneSurrogate,
  hasVisibleCharacter,
  textLength,
} from './textRules'

/**
 * The server's refusal texts for a create, byte for byte (`PersonaAdminMessages`:
 * PersonaProfilePatchParser.cs). `personaMessages.test.ts` pins them.
 */
export const PERSONA_CREATE_MESSAGES = {
  bodyNotObject: 'The request body must be a JSON object with displayName, handle and personaType.',
  displayNameRequired: 'displayName is required.',
  handleRequired: 'handle is required.',
  handleType: 'handle must be a string.',
  handleFormat:
    'handle must be 1 to 30 letters, digits or underscores (A-Z, a-z, 0-9, _), optionally starting with @.',
  personaTypeRequired: 'personaType is required.',
  // `PersonaTypeDefaults.PersonaTypes`: ordinal order.
  personaType:
    'personaType must be one of: agency, bad-actor, business, citizen, influencer, news-outlet, '
    + 'weather-scientific.',
  // `PersonaCastSeeder.KnownAudienceBands`: smallest audience first.
  audienceBand: 'audienceBand must be one of: nano, micro, mid, large, mega.',
  verified: 'verified must be true or false.',
  avatarNotImage: 'avatarMediaId must name an image in this exercise, or be null to clear it.',
  // Persona-templates story (#53). ASSUMED wording (the contract fixes the behaviour, not the
  // text): a `templateId` must name a template of the caller's organization.
  templateUnknown:
    'templateId must name a template in this organization\'s library, or be null.',
  bioTooLong: 'bio must be at most 512 characters.',
  voiceNotesTooLong: 'voiceNotes must be at most 4000 characters.',
  backstoryTooLong: 'backstory must be at most 4000 characters.',
  unknownField: (field: string) =>
    `Unknown field '${field}'. Allowed fields: displayName, handle, personaType, audienceBand, `
    + 'verified, avatarMediaId, templateId, bio, voiceNotes, backstory.',
  /** 409 — `"@{handle} is already used in this exercise."` */
  handleTaken: (handle: string) => `@${handle} is already used in this exercise.`,
} as const

const KNOWN_FIELDS: readonly string[] = [
  'displayName', 'handle', 'personaType', 'audienceBand', 'verified', 'avatarMediaId',
  'templateId', 'bio', 'voiceNotes', 'backstory',
]
const BAND_BASE: Record<AudienceBand, number> = {
  nano: 450, micro: 4800, mid: 46000, large: 220000, mega: 1500000,
}
const AVATAR_COLORS = ['#1d4ed8', '#0f766e', '#b45309', '#7c3aed', '#be123c', '#15803d', '#475569']
/** `Persona.DefaultJoinedAt` stand-in: a staff-created persona has no history. */
const DEFAULT_JOINED_AT = '2020-01-01T00:00:00.000Z'

function stableHash(input: string): number {
  let hash = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function refuse(config: InternalAxiosRequestConfig, status: number, data: unknown): Promise<never> {
  return Promise.reject(
    new AxiosError(
      `Request failed with status code ${status}`,
      AxiosError.ERR_BAD_REQUEST,
      config,
      null,
      { data, status, statusText: status === 409 ? 'Conflict' : 'Bad Request', headers: {}, config },
    ),
  )
}

export const personaCreateMockAdapter: AxiosAdapter = async config => {
  let body: unknown
  try {
    body = JSON.parse(typeof config.data === 'string' ? config.data : '')
  } catch {
    return refuse(config, 400, PERSONA_CREATE_MESSAGES.bodyNotObject)
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return refuse(config, 400, PERSONA_CREATE_MESSAGES.bodyNotObject)
  }
  const record = body as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!KNOWN_FIELDS.includes(key)) {
      return refuse(config, 400, PERSONA_CREATE_MESSAGES.unknownField(key))
    }
  }

  // Values in body order (the server reports the first invalid one), then the required checks.
  let displayName: string | undefined
  let handle: string | undefined
  let type: ReturnType<typeof typeOption>
  let band: AudienceBand | undefined
  for (const key of Object.keys(record)) {
    const value = record[key]
    if (key === 'displayName') {
      if (value === null) return refuse(config, 400, PERSONA_ADMIN_MESSAGES.displayNameNull)
      if (typeof value !== 'string') {
        return refuse(config, 400, PERSONA_ADMIN_MESSAGES.displayNameNotString)
      }
      const cleaned = sanitizeText(value).trim()
      if (hasLoneSurrogate(value) || textLength(value) > 400) {
        return refuse(config, 400, PERSONA_ADMIN_MESSAGES.displayNameLength)
      }
      if (hasControlCharacter(value, false) || hasBidiOverride(value)) {
        return refuse(config, 400, PERSONA_ADMIN_MESSAGES.displayNameControlOrBidi)
      }
      if (textLength(cleaned) < 1 || textLength(cleaned) > 100) {
        return refuse(config, 400, PERSONA_ADMIN_MESSAGES.displayNameLength)
      }
      if (!hasVisibleCharacter(cleaned)) {
        return refuse(config, 400, PERSONA_ADMIN_MESSAGES.displayNameInvisible)
      }
      displayName = cleaned
    } else if (key === 'handle') {
      // The create parser treats a null handle as missing (HandleRequired), unlike the PATCH.
      if (value === null) return refuse(config, 400, PERSONA_CREATE_MESSAGES.handleRequired)
      if (typeof value !== 'string') return refuse(config, 400, PERSONA_CREATE_MESSAGES.handleType)
      if (handleProblem(value) !== undefined) {
        return refuse(config, 400, PERSONA_CREATE_MESSAGES.handleFormat)
      }
      handle = normalizeHandle(value)
    } else if (key === 'personaType') {
      if (value === null) {
        return refuse(config, 400, PERSONA_CREATE_MESSAGES.personaTypeRequired)
      }
      type = typeOption(value as never)
      if (type === undefined) return refuse(config, 400, PERSONA_CREATE_MESSAGES.personaType)
    } else if (key === 'audienceBand') {
      if (value !== null) {
        const found = AUDIENCE_BAND_OPTIONS.find(option => option.value === value)
        if (found === undefined) return refuse(config, 400, PERSONA_CREATE_MESSAGES.audienceBand)
        band = found.value
      }
    } else if (key === 'verified') {
      if (value === null) return refuse(config, 400, PERSONA_ADMIN_MESSAGES.verifiedNull)
      if (typeof value !== 'boolean') return refuse(config, 400, PERSONA_CREATE_MESSAGES.verified)
    }
  }
  // Persona-templates story (#53): optional text members and the template reference.
  const optionalText: Record<'bio' | 'voiceNotes' | 'backstory', string | undefined> = {
    bio: undefined, voiceNotes: undefined, backstory: undefined,
  }
  for (const [field, max, message] of [
    ['bio', 512, PERSONA_CREATE_MESSAGES.bioTooLong],
    ['voiceNotes', 4000, PERSONA_CREATE_MESSAGES.voiceNotesTooLong],
    ['backstory', 4000, PERSONA_CREATE_MESSAGES.backstoryTooLong],
  ] as const) {
    const value = record[field]
    if (value === undefined || value === null) continue
    if (typeof value !== 'string') return refuse(config, 400, message)
    const cleaned = sanitizeText(value).trim()
    if (textLength(cleaned) > max) return refuse(config, 400, message)
    if (cleaned !== '') optionalText[field] = cleaned
  }
  let templateId = ''
  if (record.templateId !== undefined && record.templateId !== null) {
    if (typeof record.templateId !== 'string' || mockTemplateById(record.templateId) === undefined) {
      return refuse(config, 400, PERSONA_CREATE_MESSAGES.templateUnknown)
    }
    templateId = record.templateId
  }
  if (displayName === undefined) {
    return refuse(config, 400, PERSONA_CREATE_MESSAGES.displayNameRequired)
  }
  if (handle === undefined) return refuse(config, 400, PERSONA_CREATE_MESSAGES.handleRequired)
  if (type === undefined) return refuse(config, 400, PERSONA_CREATE_MESSAGES.personaTypeRequired)
  band = band ?? type.defaultBand

  let avatarUrl: string | undefined
  if (record.avatarMediaId !== undefined && record.avatarMediaId !== null) {
    const asset = typeof record.avatarMediaId === 'string'
      ? getMockMediaAsset(record.avatarMediaId)
      : undefined
    if (asset === undefined || asset.kind !== 'image') {
      return refuse(config, 400, PERSONA_CREATE_MESSAGES.avatarNotImage)
    }
    avatarUrl = asset.url
  }

  if (mockHandleTaken(handle)) {
    return refuse(config, 409, PERSONA_CREATE_MESSAGES.handleTaken(handle))
  }

  const spread = Math.floor((stableHash(handle) % 400) / 1000 * BAND_BASE[band])
  const persona: StaffPersona = {
    id: personaIdForHandle(handle),
    exerciseId: mockDirectory()[0]?.exerciseId ?? 'ex-mock-0001',
    templateId,
    displayName,
    handle,
    kind: type.kind,
    personaType: type.value,
    verified: record.verified === true,
    avatarColor: AVATAR_COLORS[stableHash(handle.toLowerCase()) % AVATAR_COLORS.length] ?? '#475569',
    initials: initialsForDisplayName(displayName),
    audienceBand: band,
    followerCount: BAND_BASE[band] + spread,
    audienceMagnitude: BAND_BASE[band] + spread,
    joinedAt: DEFAULT_JOINED_AT,
    createdByStaff: true,
    ...(optionalText.bio !== undefined ? { bio: optionalText.bio } : {}),
    ...(optionalText.voiceNotes !== undefined ? { voiceNotes: optionalText.voiceNotes } : {}),
    ...(optionalText.backstory !== undefined ? { backstory: optionalText.backstory } : {}),
    ...(avatarUrl !== undefined ? { avatarUrl } : {}),
  }
  addToMockDirectory(persona)
  return { data: persona, status: 201, statusText: 'Created', headers: {}, config }
}

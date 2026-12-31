/**
 * features/controller/personaEdit/personaEditMock.ts
 * ---------------------------------------------------------------------------
 * The MOCK adapter for the persona profile edit (demo-polish story 21 / PE-FE).
 * Dev/UAT-on-mock-data and tests ONLY — `personaEditService` routes through this
 * only when `USE_MOCK_DATA` is true (the one flip point, `@/core/config/mockData`).
 *
 * It re-implements PE-BE's SHIPPED contract (`PATCH /api/staff/personas/{id}`,
 * JSON merge-patch / RFC 7396) closely enough that the console behaves in mock
 * mode exactly as it will against the real server — including the EXACT 400 texts
 * (`PersonaAdminMessages`), because the console shows the server's text to the
 * controller verbatim and a mock that worded things differently would let a UI
 * built against it look right and read wrong live.
 *
 *   absent field          unchanged
 *   null                  clears — ONLY bio, location, avatarMediaId, bannerMediaId
 *   displayName           1..100 after sanitize+trim; not null
 *   bio / location        <= 512 / <= 100 after sanitize+trim; "" after sanitize => cleared
 *   verified              boolean; not null
 *   avatarMediaId /       an IMAGE asset (mock media registry); anything else —
 *   bannerMediaId         unknown id, a video — is the one 400 text
 *   imitatesPersonaId     (story 33, DF-49) a persona id or null to clear. 400 when the target is
 *                         the persona itself, does not resolve in this exercise (the SAME text
 *                         as unknown), or is not verified, or when the edited persona is verified
 *                         after the patch (only an unverified persona can imitate). Checked after
 *                         the 404, so the persona and its exercise are known.
 *   handle                (persona create story, #55) a staff-created persona only; 409 for a
 *                         seeded one
 *                         ("This handle can no longer change: ...") or a taken handle
 *   personaType, audienceBand   a known value (the mock cannot see "used", so it never 409s)
 *   kind, exerciseId, any unknown field   400 (never ignored)
 *   `{}`                  valid, 200, no change
 *   body > 65536 bytes    400
 *   unknown persona       404 with an empty body
 *   Content-Type          application/merge-patch+json or application/json, else 415
 *
 * PE-BE Gate-1 fold (5cee307; text hygiene) — lengths are UTF-16 UNITS (`.length`, the
 * server's `string.Length`: an emoji counts 2) and:
 *   - raw text longer than 4x the field's bound (displayName > 400, bio > 2048,
 *     location > 400) is refused BEFORE sanitizing, with the field's ordinary
 *     length message;
 *   - a lone UTF-16 surrogate anywhere => the "must be a JSON object ..." 400;
 *   - C0/C1 control characters and bidi overrides (U+202A-202E, U+2066-2069) in
 *     displayName, bio or location => 400 (the bio alone may carry CR / LF / TAB);
 *   - a displayName with no visible character => 400;
 *   - look-alike (homoglyph) names are ALLOWED (SOC-052);
 *   - any Content-Type other than application/json or application/merge-patch+json
 *     (charset parameter fine) => 415.
 * The texts below are the server's own (PersonaAdminMessages, after the fold). The
 * console never depends on them: it shows whatever sentence the server sends,
 * verbatim.
 *
 * Validation order mirrors the server's: body (400) -> persona (404) -> media
 * (400). A refusal writes nothing.
 *
 * ## "Mock mode edits the mock directory"
 * The mock persona DIRECTORY is `SEEDED_PERSONAS` (`features/personas`): the array
 * both mock read adapters (`resolvePersonas` / `resolveStaffPersonas`) and
 * `personaById` re-read on every request. A successful mock edit REPLACES the
 * edited element in that array (the persona objects themselves stay immutable
 * snapshots — a held reference never changes under a component), so after
 * `invalidatePersonas()` every mounted persona hook — the console picker, the
 * participant feed's author lookup — re-resolves and shows the new name, bio and
 * avatar. The array is typed `readonly` for everyone else; this module is its one
 * sanctioned writer, and {@link resetMockPersonaEdits} puts every pristine seed
 * back (tests; also useful from a dev console).
 *
 * `initials` are RE-DERIVED from the new display name on a rename, by the server's rule
 * ({@link initialsForDisplayName}: the first letter or digit of each of the first two
 * words that have one, upper-cased) — the real server derives them from the name on
 * every read, so a rename changes the monogram live. `avatarColor` is derived from the
 * HANDLE, which cannot change, so it stays as seeded.
 *
 * Sanitization (NFR-004): the real server strips markup from the three text
 * fields with `PostSanitizer`; the mock uses the client's equivalent
 * (`sanitizeText`, strip-not-encode) so `<script>` in a bio never lands in the
 * mock directory either.
 */

import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios'
import { getMockMediaAsset } from '@/core/media'
import {
  SEEDED_PERSONAS,
  isPersonaType,
  type AudienceBand,
  type PersonaType,
  type StaffPersona,
} from '@/features/personas'
import { BIO_ALLOWS_LAYOUT_WHITESPACE } from './personaEditForm'
import { handleProblem, normalizeHandle } from './handleRule'
import { AUDIENCE_BAND_OPTIONS, typeOption } from './personaCreateForm'
import { sanitizeText } from '@/features/social/services/sanitize'
import {
  hasBidiOverride,
  hasControlCharacter,
  hasLoneSurrogate,
  hasVisibleCharacter,
  textLength,
} from './textRules'

/** The server's refusal texts (`PersonaAdminMessages`) — verbatim. */
export const PERSONA_ADMIN_MESSAGES = {
  bodyNotObject:
    'The request body must be a JSON object naming the fields to change (JSON merge-patch).',
  bodyTooLarge: 'The request body must be at most 65536 bytes.',
  displayNameNull: 'displayName cannot be null.',
  displayNameNotString: 'displayName must be a string.',
  displayNameLength: 'displayName must be 1 to 100 characters.',
  displayNameInvisible: 'displayName must contain at least one visible character.',
  displayNameControlOrBidi:
    'displayName must not contain control characters or bidirectional override characters.',
  bioControlOrBidi:
    'bio must not contain control characters (line breaks and tabs are allowed) or '
    + 'bidirectional override characters.',
  locationControlOrBidi:
    'location must not contain control characters or bidirectional override characters.',
  unsupportedContentType:
    'Content-Type must be application/json or application/merge-patch+json.',
  bioNotString: 'bio must be a string or null.',
  bioTooLong: 'bio must be at most 512 characters.',
  locationNotString: 'location must be a string or null.',
  // Persona-templates story (#53). ASSUMED wording (the contract names the fields, not the
  // texts): the console shows whatever sentence the server sends verbatim.
  voiceNotesNotString: 'voiceNotes must be a string or null.',
  voiceNotesTooLong: 'voiceNotes must be at most 4000 characters.',
  voiceNotesControlOrBidi:
    'voiceNotes must not contain control characters (line breaks and tabs are allowed) or '
    + 'bidirectional override characters.',
  backstoryNotString: 'backstory must be a string or null.',
  backstoryTooLong: 'backstory must be at most 4000 characters.',
  backstoryControlOrBidi:
    'backstory must not contain control characters (line breaks and tabs are allowed) or '
    + 'bidirectional override characters.',
  locationTooLong: 'location must be at most 100 characters.',
  verifiedNull: 'verified cannot be null.',
  verifiedNotBoolean: 'verified must be true or false.',
  // Byte-for-byte the server's PersonaAdminMessages (a malformed id gets the not-found text).
  imitatesNotId: 'imitatesPersonaId must name a persona in this exercise, or be null to clear it.',
  imitatesSelf: 'imitatesPersonaId cannot name the persona itself.',
  imitatesUnknown: 'imitatesPersonaId must name a persona in this exercise, or be null to clear it.',
  imitatesNotVerified: 'imitatesPersonaId must name a verified persona.',
  imitatesWhileVerified:
    'Only an unverified persona can imitate another. Set verified to false, or clear imitatesPersonaId.',
  avatarNotImage: 'avatarMediaId must name an image in this exercise, or be null to clear it.',
  bannerNotImage: 'bannerMediaId must name an image in this exercise, or be null to clear it.',
  /** `handle cannot be changed.` / `kind ...` / `personaType ...` / `exerciseId ...`. */
  immutable: (field: string) => `${field} cannot be changed.`,
  /** Persona create story (#55): the handle patch. */
  handleInvalid:
    'handle must be 1 to 30 letters, digits or underscores (A-Z, a-z, 0-9, _), optionally starting with @.',
  /** 409 — a seeded persona, or a staff-created one that has already been used. */
  handleLocked: 'This handle can no longer change: the persona has already been used.',
  personaTypeInvalid: 'personaType must be one of the known persona types.',
  audienceBandInvalid: 'audienceBand must be one of the known audience sizes.',
  handleTaken: (handle: string) => `@${handle} is already used in this exercise.`,
  unknownField: (field: string) =>
    `Unknown field '${field}'. Editable fields: displayName, bio, location, verified, ` +
    'avatarMediaId, bannerMediaId, imitatesPersonaId, handle, voiceNotes, backstory, '
    + 'personaType, audienceBand.',
} as const

const MAX_BODY_BYTES = 65536
/** Raw text longer than this many times a field's bound is refused before sanitizing. */
const RAW_LENGTH_FACTOR = 4
const IMMUTABLE_FIELDS: readonly string[] = ['kind', 'exerciseId']
const EDITABLE_FIELDS: readonly string[] = [
  'handle',
  'displayName',
  'bio',
  'location',
  'verified',
  'avatarMediaId',
  'bannerMediaId',
  'imitatesPersonaId',
  'voiceNotes',
  'backstory',
  'personaType',
  'audienceBand',
]

// ---------------------------------------------------------------------------
// The mock persona directory
// ---------------------------------------------------------------------------

/** First-write snapshots of the seeds, so {@link resetMockPersonaEdits} can undo edits. */
const pristineSeeds = new Map<string, StaffPersona>()

/** `SEEDED_PERSONAS` as the writable array it really is at runtime (see the header). */
function directory(): StaffPersona[] {
  return SEEDED_PERSONAS as StaffPersona[]
}

/** Replaces the directory entry with the same id; returns false when there is none. */
function replaceInDirectory(next: StaffPersona): boolean {
  const entries = directory()
  const index = entries.findIndex(entry => entry.id === next.id)
  const current = entries[index]
  if (current === undefined) return false
  if (!pristineSeeds.has(current.id)) pristineSeeds.set(current.id, current)
  entries[index] = next
  return true
}

/** The mock directory (read-only view for the create adapter). */
export function mockDirectory(): readonly StaffPersona[] {
  return directory()
}

/** Replaces a persona in the directory (the archive / restore adapter's write seam). */
export function updateMockPersona(next: StaffPersona): void {
  replaceInDirectory(next)
}

/** Ids of personas ADDED by the create adapter, so the reset can remove exactly those. */
const addedIds = new Set<string>()

/** Appends a staff-created persona (persona create story, #55). */
export function addToMockDirectory(persona: StaffPersona): void {
  directory().push(persona)
  addedIds.add(persona.id)
}

/** True when `handle` (any case) is already taken in the mock exercise (the server's rule). */
export function mockHandleTaken(handle: string, exceptPersonaId?: string): boolean {
  const lowered = handle.toLowerCase()
  return directory().some(
    entry => entry.id !== exceptPersonaId && entry.handle.toLowerCase() === lowered,
  )
}

/** Test/dev: restores every edited persona to its seeded state and removes created ones. */
export function resetMockPersonaEdits(): void {
  const entries = directory()
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry !== undefined && addedIds.has(entry.id)) entries.splice(index, 1)
  }
  addedIds.clear()
  for (const [id, pristine] of pristineSeeds) {
    const index = entries.findIndex(entry => entry.id === id)
    if (index >= 0) entries[index] = pristine
  }
  pristineSeeds.clear()
}

// ---------------------------------------------------------------------------
// Validation (server order: body -> persona -> media)
// ---------------------------------------------------------------------------

type MockPatchFailure = { readonly ok: false; readonly message: string }

/** A validated, sanitized patch: only the members the body actually named. */
interface ParsedPatch {
  readonly handle?: string
  readonly displayName?: string
  readonly bio?: string | null
  readonly location?: string | null
  readonly verified?: boolean
  readonly avatarMediaId?: string | null
  readonly bannerMediaId?: string | null
  readonly imitatesPersonaId?: string | null
  readonly voiceNotes?: string | null
  readonly backstory?: string | null
  readonly personaType?: PersonaType
  readonly audienceBand?: AudienceBand
}

function fail(message: string): MockPatchFailure {
  return { ok: false, message }
}

/** Sanitizes and trims; empty after sanitizing means "cleared". */
function cleanedText(value: string): string | null {
  const cleaned = sanitizeText(value).trim()
  return cleaned === '' ? null : cleaned
}

/** The order the server checks a text value in; `undefined` = the value passes. */
function textHygieneFailure(
  value: string,
  max: number,
  messages: { readonly tooLong: string; readonly controlOrBidi: string },
  allowLayoutWhitespace: boolean,
): MockPatchFailure | undefined {
  if (hasLoneSurrogate(value)) return fail(PERSONA_ADMIN_MESSAGES.bodyNotObject)
  if (textLength(value) > RAW_LENGTH_FACTOR * max) return fail(messages.tooLong)
  if (hasControlCharacter(value, allowLayoutWhitespace) || hasBidiOverride(value)) {
    return fail(messages.controlOrBidi)
  }
  return undefined
}

/** Validates one clearable text field (`bio`, `location`). */
function parseClearableText(
  value: unknown,
  max: number,
  messages: { notString: string; tooLong: string; controlOrBidi: string },
  allowLayoutWhitespace: boolean,
): { readonly ok: true; readonly value: string | null } | MockPatchFailure {
  if (value === null) return { ok: true, value: null }
  if (typeof value !== 'string') return fail(messages.notString)
  const refused = textHygieneFailure(value, max, messages, allowLayoutWhitespace)
  if (refused !== undefined) return refused
  const cleaned = cleanedText(value)
  if (cleaned !== null && textLength(cleaned) > max) return fail(messages.tooLong)
  return { ok: true, value: cleaned }
}

/**
 * Validates the body against the contract, WITHOUT the media-existence check
 * (that needs the persona's exercise and so comes after the 404 check).
 */
function parseBody(
  raw: unknown,
): { readonly ok: true; readonly patch: ParsedPatch } | MockPatchFailure {
  const text = typeof raw === 'string' ? raw : ''
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    return fail(PERSONA_ADMIN_MESSAGES.bodyTooLarge)
  }

  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return fail(PERSONA_ADMIN_MESSAGES.bodyNotObject)
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return fail(PERSONA_ADMIN_MESSAGES.bodyNotObject)
  }
  const record = body as Record<string, unknown>

  for (const key of Object.keys(record)) {
    if (IMMUTABLE_FIELDS.includes(key)) return fail(PERSONA_ADMIN_MESSAGES.immutable(key))
    if (!EDITABLE_FIELDS.includes(key)) return fail(PERSONA_ADMIN_MESSAGES.unknownField(key))
  }

  const patch: { -readonly [K in keyof ParsedPatch]: ParsedPatch[K] } = {}

  if ('handle' in record) {
    const value = record.handle
    if (typeof value !== 'string' || handleProblem(value) !== undefined) {
      return fail(PERSONA_ADMIN_MESSAGES.handleInvalid)
    }
    patch.handle = normalizeHandle(value)
  }
  if ('displayName' in record) {
    const value = record.displayName
    if (value === null) return fail(PERSONA_ADMIN_MESSAGES.displayNameNull)
    if (typeof value !== 'string') return fail(PERSONA_ADMIN_MESSAGES.displayNameNotString)
    const refused = textHygieneFailure(
      value,
      100,
      {
        tooLong: PERSONA_ADMIN_MESSAGES.displayNameLength,
        controlOrBidi: PERSONA_ADMIN_MESSAGES.displayNameControlOrBidi,
      },
      false,
    )
    if (refused !== undefined) return refused
    const cleaned = cleanedText(value)
    if (cleaned === null || textLength(cleaned) > 100) {
      return fail(PERSONA_ADMIN_MESSAGES.displayNameLength)
    }
    if (!hasVisibleCharacter(cleaned)) return fail(PERSONA_ADMIN_MESSAGES.displayNameInvisible)
    patch.displayName = cleaned
  }
  if ('bio' in record) {
    const parsed = parseClearableText(
      record.bio,
      512,
      {
        notString: PERSONA_ADMIN_MESSAGES.bioNotString,
        tooLong: PERSONA_ADMIN_MESSAGES.bioTooLong,
        controlOrBidi: PERSONA_ADMIN_MESSAGES.bioControlOrBidi,
      },
      BIO_ALLOWS_LAYOUT_WHITESPACE,
    )
    if (!parsed.ok) return parsed
    patch.bio = parsed.value
  }
  if ('location' in record) {
    const parsed = parseClearableText(
      record.location,
      100,
      {
        notString: PERSONA_ADMIN_MESSAGES.locationNotString,
        tooLong: PERSONA_ADMIN_MESSAGES.locationTooLong,
        controlOrBidi: PERSONA_ADMIN_MESSAGES.locationControlOrBidi,
      },
      false,
    )
    if (!parsed.ok) return parsed
    patch.location = parsed.value
  }
  for (const [field, max, messages] of [
    ['voiceNotes', 4000, {
      notString: PERSONA_ADMIN_MESSAGES.voiceNotesNotString,
      tooLong: PERSONA_ADMIN_MESSAGES.voiceNotesTooLong,
      controlOrBidi: PERSONA_ADMIN_MESSAGES.voiceNotesControlOrBidi,
    }],
    ['backstory', 4000, {
      notString: PERSONA_ADMIN_MESSAGES.backstoryNotString,
      tooLong: PERSONA_ADMIN_MESSAGES.backstoryTooLong,
      controlOrBidi: PERSONA_ADMIN_MESSAGES.backstoryControlOrBidi,
    }],
  ] as const) {
    if (!(field in record)) continue
    const parsed = parseClearableText(record[field], max, messages, true)
    if (!parsed.ok) return parsed
    patch[field] = parsed.value
  }
  if ('personaType' in record) {
    if (!isPersonaType(record.personaType)) return fail(PERSONA_ADMIN_MESSAGES.personaTypeInvalid)
    patch.personaType = record.personaType
  }
  if ('audienceBand' in record) {
    const band = AUDIENCE_BAND_OPTIONS.find(option => option.value === record.audienceBand)
    if (band === undefined) return fail(PERSONA_ADMIN_MESSAGES.audienceBandInvalid)
    patch.audienceBand = band.value
  }
  if ('verified' in record) {
    const value = record.verified
    if (value === null) return fail(PERSONA_ADMIN_MESSAGES.verifiedNull)
    if (typeof value !== 'boolean') return fail(PERSONA_ADMIN_MESSAGES.verifiedNotBoolean)
    patch.verified = value
  }
  if ('imitatesPersonaId' in record) {
    const value = record.imitatesPersonaId
    if (value !== null && (typeof value !== 'string' || value.trim() === '')) {
      return fail(PERSONA_ADMIN_MESSAGES.imitatesNotId)
    }
    patch.imitatesPersonaId = value
  }
  // Media members: shape only here (string or null); existence/kind after the 404 check.
  for (const field of ['avatarMediaId', 'bannerMediaId'] as const) {
    if (!(field in record)) continue
    const value = record[field]
    if (value !== null && typeof value !== 'string') {
      return fail(
        field === 'avatarMediaId'
          ? PERSONA_ADMIN_MESSAGES.avatarNotImage
          : PERSONA_ADMIN_MESSAGES.bannerNotImage,
      )
    }
    patch[field] = value
  }

  return { ok: true, patch }
}

// ---------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------

function refuse(
  config: InternalAxiosRequestConfig,
  status: number,
  statusText: string,
  data: unknown,
): Promise<never> {
  return Promise.reject(
    new AxiosError(
      `Request failed with status code ${status}`,
      status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST,
      config,
      null,
      { data, status, statusText, headers: {}, config },
    ),
  )
}

/** The persona id of `/staff/personas/{id}` (the last path segment), decoded. */
function personaIdOf(url: string | undefined): string {
  const segment = (url ?? '').split('?')[0]?.split('/').pop() ?? ''
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/**
 * The server's `PersonaDerivedPresentation.InitialsForDisplayName` (Wave 1b fold): split
 * on whitespace; for each word take its first LETTER OR DIGIT code point (`\p{L}` or
 * `\p{Nd}`, .NET's `Rune.IsLetterOrDigit`), upper-cased invariantly; skip words with
 * none; stop at two. So "🌊 Fairhaven Water" gives "FW" and an all-emoji name gives ""
 * (the avatar then falls back to the silhouette). Code-point aware: an astral letter
 * is kept whole, never split into a lone surrogate.
 */
export function initialsForDisplayName(displayName: string): string {
  let initials = ''
  let found = 0
  for (const word of displayName.split(/\s+/)) {
    const first = Array.from(word).find(char => /[\p{L}\p{Nd}]/u.test(char))
    if (first === undefined) continue
    // .NET's Rune.ToUpperInvariant maps one code point to one; JS may expand ('ß' -> 'SS').
    const upper = first.toUpperCase()
    initials += Array.from(upper).length === 1 ? upper : first
    found += 1
    if (found === 2) break
  }
  return initials
}

/**
 * Applies a validated patch to `current`. `null` removes the optional member (the server's
 * response omits absent members, except `imitatesPersonaId`, which it always sends and sends as
 * `null` when unset; the client reads absent and `null` the same).
 */
function applyPatch(
  current: StaffPersona,
  patch: ParsedPatch,
  urls: { readonly avatarUrl?: string; readonly bannerUrl?: string },
): StaffPersona {
  const {
    bio, location, avatarUrl, bannerUrl, imitatesPersonaId, voiceNotes, backstory, ...rest
  } = current
  const nextImitates = patch.imitatesPersonaId === undefined
    ? imitatesPersonaId
    : (patch.imitatesPersonaId ?? undefined)
  const nextBio = patch.bio === undefined ? bio : (patch.bio ?? undefined)
  const nextLocation = patch.location === undefined ? location : (patch.location ?? undefined)
  const nextVoiceNotes = patch.voiceNotes === undefined
    ? voiceNotes
    : (patch.voiceNotes ?? undefined)
  const nextBackstory = patch.backstory === undefined ? backstory : (patch.backstory ?? undefined)
  const nextAvatarUrl = patch.avatarMediaId === undefined ? avatarUrl : urls.avatarUrl
  const nextBannerUrl = patch.bannerMediaId === undefined ? bannerUrl : urls.bannerUrl
  return {
    ...rest,
    handle: patch.handle ?? current.handle,
    displayName: patch.displayName ?? current.displayName,
    initials:
      patch.displayName !== undefined
        ? initialsForDisplayName(patch.displayName)
        : current.initials,
    verified: patch.verified ?? current.verified,
    personaType: patch.personaType ?? current.personaType,
    kind: typeOption(patch.personaType ?? '')?.kind ?? current.kind,
    audienceBand: patch.audienceBand ?? current.audienceBand,
    ...(nextImitates !== undefined ? { imitatesPersonaId: nextImitates } : {}),
    ...(nextBio !== undefined ? { bio: nextBio } : {}),
    ...(nextLocation !== undefined ? { location: nextLocation } : {}),
    ...(nextVoiceNotes !== undefined ? { voiceNotes: nextVoiceNotes } : {}),
    ...(nextBackstory !== undefined ? { backstory: nextBackstory } : {}),
    ...(nextAvatarUrl !== undefined ? { avatarUrl: nextAvatarUrl } : {}),
    ...(nextBannerUrl !== undefined ? { bannerUrl: nextBannerUrl } : {}),
  }
}

/** `GET /staff/personas/{id}/used`: in the mock nothing counts as used. */
export const personaUsedMockAdapter: AxiosAdapter = async config =>
  ({ data: { used: false }, status: 200, statusText: 'OK', headers: {}, config })

/**
 * `PATCH /staff/personas/{id}` against the mock directory. See the module header.
 */
export const personaPatchMockAdapter: AxiosAdapter = async config => {
  // The server accepts only these two media types for the body (415 otherwise).
  const contentType = String(config.headers?.get('Content-Type') ?? '').toLowerCase()
  if (
    !contentType.startsWith('application/merge-patch+json')
    && !contentType.startsWith('application/json')
  ) {
    return refuse(
      config,
      415,
      'Unsupported Media Type',
      PERSONA_ADMIN_MESSAGES.unsupportedContentType,
    )
  }

  const parsed = parseBody(config.data)
  if (!parsed.ok) return refuse(config, 400, 'Bad Request', parsed.message)

  const personaId = personaIdOf(config.url)
  const current = directory().find(entry => entry.id === personaId)
  if (current === undefined) return refuse(config, 404, 'Not Found', '')

  // Handle (persona create story, #55): only a staff-created persona may change it (the mock
  // cannot see "used", so it allows it until the real server says otherwise); a seeded one is
  // always 409. Its own handle in another case is fine; another persona's is taken.
  const newHandle = parsed.patch.handle
  if (newHandle !== undefined) {
    if (current.createdByStaff !== true) {
      return refuse(config, 409, 'Conflict', PERSONA_ADMIN_MESSAGES.handleLocked)
    }
    if (mockHandleTaken(newHandle, current.id)) {
      return refuse(config, 409, 'Conflict', PERSONA_ADMIN_MESSAGES.handleTaken(newHandle))
    }
  }

  // Media: an image asset, or null to clear. Same text for unknown and non-image.
  const urls: { avatarUrl?: string; bannerUrl?: string } = {}
  for (const [field, message, target] of [
    ['avatarMediaId', PERSONA_ADMIN_MESSAGES.avatarNotImage, 'avatarUrl'],
    ['bannerMediaId', PERSONA_ADMIN_MESSAGES.bannerNotImage, 'bannerUrl'],
  ] as const) {
    const id = parsed.patch[field]
    if (id === undefined || id === null) continue
    const asset = getMockMediaAsset(id)
    if (asset === undefined || asset.kind !== 'image') return refuse(config, 400, 'Bad Request', message)
    urls[target] = asset.url
  }

  // Imitation (story 33), checked after media as the server does: the target must resolve
  // in THIS persona's exercise (an id from another exercise reads exactly like an unknown
  // one) and be verified; only an UNVERIFIED persona (after the patch) may carry one.
  const target = parsed.patch.imitatesPersonaId
  if (target !== undefined && target !== null) {
    if (target === current.id) {
      return refuse(config, 400, 'Bad Request', PERSONA_ADMIN_MESSAGES.imitatesSelf)
    }
    const imitated = directory().find(
      entry => entry.id === target && entry.exerciseId === current.exerciseId,
    )
    if (imitated === undefined) {
      return refuse(config, 400, 'Bad Request', PERSONA_ADMIN_MESSAGES.imitatesUnknown)
    }
    if (!imitated.verified) {
      return refuse(config, 400, 'Bad Request', PERSONA_ADMIN_MESSAGES.imitatesNotVerified)
    }
    if (parsed.patch.verified ?? current.verified) {
      return refuse(config, 400, 'Bad Request', PERSONA_ADMIN_MESSAGES.imitatesWhileVerified)
    }
  }

  const updated = applyPatch(current, parsed.patch, urls)
  replaceInDirectory(updated)
  return { data: updated, status: 200, statusText: 'OK', headers: {}, config }
}

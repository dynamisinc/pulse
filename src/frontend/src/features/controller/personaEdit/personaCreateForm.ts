/**
 * features/controller/personaEdit/personaCreateForm.ts
 * ---------------------------------------------------------------------------
 * Pure form logic for the persona CREATE dialog (persona-management story 03 +
 * persona-operation story 05, #55; docs/features/persona-management/03-*.md "Build decisions
 * 2026-12-16"). Staff world, no React, no theme.
 *
 * What lives here:
 *   - the persona TYPE options (labels, kind derived from the type, default audience size) —
 *     the binding table from the build decisions. `kind` is derived by the server and is never
 *     asked; the table's `kind` column is here only to say who the persona is in the preview;
 *   - the AUDIENCE SIZE options;
 *   - `CreatePersonaDraft`, its validation (display name by the SAME rules as the edit dialog,
 *     handle by `handleRule`) and `buildCreateBody`, the JSON body of `POST /api/staff/personas`.
 *
 * Audience defaulting: the dialog never stores the defaulted band. `audienceBand` is `null`
 * until the user picks one; `effectiveAudienceBand` is what the select shows and what is sent.
 * So changing the type re-defaults the band only while the user has not touched it.
 */

import { PERSONA_TYPES, type AudienceBand, type PersonaKind, type PersonaType } from '@/features/personas'
import { handleProblem, normalizeHandle } from './handleRule'
import { DISPLAY_NAME_MAX, validateDraft } from './personaEditForm'
import type { ImageChoice } from './types'

export { DISPLAY_NAME_MAX }

export interface PersonaTypeOption {
  readonly value: PersonaType
  readonly label: string
  readonly kind: PersonaKind
  readonly defaultBand: AudienceBand
}

/** Build decision table: personaType -> kind and default audience band. In display order. */
export const PERSONA_TYPE_OPTIONS: readonly PersonaTypeOption[] = [
  { value: 'agency', label: 'Agency', kind: 'org', defaultBand: 'large' },
  { value: 'news-outlet', label: 'News outlet', kind: 'org', defaultBand: 'large' },
  { value: 'weather-scientific', label: 'Weather / scientific', kind: 'org', defaultBand: 'mid' },
  { value: 'business', label: 'Business', kind: 'org', defaultBand: 'mid' },
  { value: 'influencer', label: 'Influencer', kind: 'human', defaultBand: 'mid' },
  { value: 'citizen', label: 'Citizen', kind: 'human', defaultBand: 'nano' },
  { value: 'bad-actor', label: 'Bad actor', kind: 'human', defaultBand: 'micro' },
]

export const AUDIENCE_BAND_OPTIONS: readonly { readonly value: AudienceBand; readonly label: string }[] = [
  { value: 'nano', label: 'Nano (hundreds of followers)' },
  { value: 'micro', label: 'Micro (thousands)' },
  { value: 'mid', label: 'Mid (tens of thousands)' },
  { value: 'large', label: 'Large (hundreds of thousands)' },
  { value: 'mega', label: 'Mega (millions)' },
]

/** The type's option, or `undefined` for the empty "Choose a type" state. */
export function typeOption(value: PersonaType | ''): PersonaTypeOption | undefined {
  return PERSONA_TYPE_OPTIONS.find(option => option.value === value)
}

/** The dialog's working copy. */
export interface CreatePersonaDraft {
  readonly displayName: string
  /** As typed; an `@` prefix is tolerated and stripped (`normalizeHandle`). */
  readonly handle: string
  /** `''` until the user chooses (a deliberate pick: a wrong default type misleads the exercise). */
  readonly personaType: PersonaType | ''
  /** `null` = "the type's default": the user has not touched the audience select. */
  readonly audienceBand: AudienceBand | null
  readonly verified: boolean
  readonly avatar: ImageChoice
}

export function emptyCreateDraft(): CreatePersonaDraft {
  return {
    displayName: '',
    handle: '',
    personaType: '',
    audienceBand: null,
    verified: false,
    avatar: { mode: 'keep' },
  }
}

/** What the audience select shows and the request sends: the user's pick, else the type default. */
export function effectiveAudienceBand(draft: CreatePersonaDraft): AudienceBand | '' {
  return draft.audienceBand ?? typeOption(draft.personaType)?.defaultBand ?? ''
}

export interface CreateProblems {
  readonly displayName?: string
  readonly handle?: string
  readonly personaType?: string
}

/**
 * The inline problems. Display name is judged by the edit dialog's own rule (required,
 * 1..100, visible, no control/bidi characters) so create and edit can never disagree.
 * Reports an empty required field too; the DIALOG decides when to show a problem (not until the
 * field was touched or a Create was attempted) but always blocks Create and says why.
 */
export function validateCreateDraft(draft: CreatePersonaDraft): CreateProblems {
  const name = validateDraft(
    {
      handle: '',
      displayName: draft.displayName,
      bio: '',
      location: '',
      verified: false,
      imitatesPersonaId: null,
      avatar: { mode: 'keep' },
      banner: { mode: 'keep' },
    },
  ).displayName
  const handle = handleProblem(draft.handle)
  return {
    ...(name !== undefined ? { displayName: name } : {}),
    ...(handle !== undefined ? { handle } : {}),
    ...(draft.personaType === '' ? { personaType: 'Choose a persona type.' } : {}),
  }
}

/** The `POST /api/staff/personas` JSON body. Call only for a draft with no problems. */
export interface CreatePersonaBody {
  readonly displayName: string
  readonly handle: string
  readonly personaType: PersonaType
  readonly audienceBand: AudienceBand
  readonly verified: boolean
  readonly avatarMediaId?: string
}

export function buildCreateBody(draft: CreatePersonaDraft): CreatePersonaBody | undefined {
  const type = draft.personaType
  const band = effectiveAudienceBand(draft)
  if (type === '' || band === '' || !PERSONA_TYPES.includes(type)) return undefined
  return {
    displayName: draft.displayName.trim(),
    handle: normalizeHandle(draft.handle),
    personaType: type,
    audienceBand: band,
    verified: draft.verified,
    ...(draft.avatar.mode === 'set' ? { avatarMediaId: draft.avatar.mediaId } : {}),
  }
}

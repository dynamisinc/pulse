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

import {
  PERSONA_TYPES,
  type AudienceBand,
  type PersonaKind,
  type PersonaLibraryTemplate,
  type PersonaType,
} from '@/features/personas'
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

export const AUDIENCE_BAND_OPTIONS: readonly {
  readonly value: AudienceBand
  readonly label: string
}[] = [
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
  /** `''` until the user chooses (a deliberate pick: a wrong default type misleads). */
  readonly personaType: PersonaType | ''
  /** `null` = "the type's default": the user has not touched the audience select. */
  readonly audienceBand: AudienceBand | null
  readonly verified: boolean
  readonly avatar: ImageChoice
  /**
   * Persona-templates story (#53): the library template this draft was started from, or `null`.
   * Sent as `templateId` (a snapshot: the template's fields were copied into the draft and the
   * server stores what the body says; later template edits never change the persona).
   */
  readonly templateId: string | null
  readonly bio: string
  /** Optional on create (the template's notes pre-fill it). */
  readonly voiceNotes: string
  readonly backstory: string
}

export function emptyCreateDraft(): CreatePersonaDraft {
  return {
    templateId: null,
    bio: '',
    voiceNotes: '',
    backstory: '',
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
  readonly bio?: string
  readonly voiceNotes?: string
  readonly backstory?: string
}

/**
 * Starts a draft from a library template (persona-templates story, #53): copies EVERY template
 * field (name, handle, type, band, verified, bio, voice notes, backstory) and remembers the
 * template id. The avatar is left as it is (templates carry none until #57). The handle is the
 * template's; the exercise may already use it, which the server answers with the 409 shown on
 * the Handle field.
 */
export function draftFromTemplate(
  draft: CreatePersonaDraft,
  template: PersonaLibraryTemplate,
): CreatePersonaDraft {
  return {
    ...draft,
    templateId: template.id,
    displayName: template.displayName,
    handle: template.handle,
    personaType: template.personaType,
    audienceBand: template.audienceBand,
    verified: template.verified,
    bio: template.bio ?? '',
    voiceNotes: template.voiceNotes,
    backstory: template.backstory ?? '',
  }
}

/**
 * The inline problems. Display name is judged by the edit dialog's own rule (required,
 * 1..100, visible, no control/bidi characters) so create and edit can never disagree.
 * Reports an empty required field too; the DIALOG decides when to show a problem (not until the
 * field was touched or a Create was attempted) but always blocks Create and says why.
 */
export function validateCreateDraft(draft: CreatePersonaDraft): CreateProblems {
  const fields = validateDraft(
    {
      handle: '',
      displayName: draft.displayName,
      bio: draft.bio,
      location: '',
      verified: false,
      imitatesPersonaId: null,
      voiceNotes: draft.voiceNotes,
      backstory: draft.backstory,
      avatar: { mode: 'keep' },
      banner: { mode: 'keep' },
    },
  )
  const handle = handleProblem(draft.handle)
  return {
    ...(fields.displayName !== undefined ? { displayName: fields.displayName } : {}),
    ...(fields.voiceNotes !== undefined ? { voiceNotes: fields.voiceNotes } : {}),
    ...(fields.backstory !== undefined ? { backstory: fields.backstory } : {}),
    ...(fields.bio !== undefined ? { bio: fields.bio } : {}),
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
  /** Persona-templates story (#53): only the members that have a value are sent. */
  readonly templateId?: string
  readonly bio?: string
  readonly voiceNotes?: string
  readonly backstory?: string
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
    ...(draft.templateId !== null ? { templateId: draft.templateId } : {}),
    ...(draft.bio.trim() !== '' ? { bio: draft.bio.trim() } : {}),
    ...(draft.voiceNotes.trim() !== '' ? { voiceNotes: draft.voiceNotes.trim() } : {}),
    ...(draft.backstory.trim() !== '' ? { backstory: draft.backstory.trim() } : {}),
  }
}

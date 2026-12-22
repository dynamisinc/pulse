/**
 * features/personaLibrary/templateForm.ts
 * ---------------------------------------------------------------------------
 * Pure form logic of the persona-template editor (persona-management story 01, #53; COR-020).
 * STAFF world, no React, no theme.
 *
 *   - `TemplateDraft`: the dialog's working copy. `audienceBand` and `verified` are `null` until
 *     the user touches them, so changing the TYPE re-defaults them (the type drives the band and
 *     the verification default, COR-020) only while untouched; `effective*` is what is shown and
 *     sent (the same pattern as `personaCreateForm`).
 *   - `validateTemplateDraft`: display name, handle and the three free-text fields by the SAME
 *     rules as the persona editors (`validateDraft`, `handleRule`), plus the ONE rule that makes a
 *     template a template: **voice notes are required** (non-blank, <= 4000). The server is the
 *     authority; this is the courtesy so a mistake reads inline.
 *   - `buildCreateBody` / `buildPatchBody`: the wire bodies. The patch carries ONLY changed
 *     members (RFC 7396); `null` clears bio / backstory, never `""`; voice notes can be changed
 *     but never cleared.
 *   - The AVATAR (story 05, #57) is one `TemplateAvatar | null` in the draft: a library pick
 *     (`avatarLibraryId`) or an organization upload (`avatarOrganizationMediaId`). Create sends the
 *     one that is set; a patch sends the new one (and `null` for the other when the source
 *     changed), or `null` for the current source to remove it, and nothing when it is unchanged.
 */

import {
  PERSONA_TYPES,
  verificationDefaultFor,
  type AudienceBand,
  type PersonaLibraryTemplate,
  type PersonaType,
  type TemplateAvatar,
} from '@/features/personas'
import { handleProblem, normalizeHandle } from '@/features/controller/personaEdit/handleRule'
import { typeOption } from '@/features/controller/personaEdit/personaCreateForm'
import { validateDraft } from '@/features/controller/personaEdit/personaEditForm'
import type { TemplateBody } from './services/templateService'

export interface TemplateDraft {
  readonly displayName: string
  /** As typed; a leading `@` is tolerated and stripped. */
  readonly handle: string
  /** `''` until chosen (a deliberate pick). */
  readonly personaType: PersonaType | ''
  /** `null` = the type's default (untouched). */
  readonly audienceBand: AudienceBand | null
  /** `null` = the type's default (untouched). */
  readonly verified: boolean | null
  readonly bio: string
  readonly voiceNotes: string
  readonly backstory: string
  /** The chosen avatar (a library pick or an uploaded image), or `null` for none. */
  readonly avatar: TemplateAvatar | null
}

export function emptyTemplateDraft(): TemplateDraft {
  return {
    displayName: '',
    handle: '',
    personaType: '',
    audienceBand: null,
    verified: null,
    bio: '',
    voiceNotes: '',
    backstory: '',
    avatar: null,
  }
}

/** A draft that reproduces `template` exactly (every field explicit, so the diff starts empty). */
export function draftFromTemplate(template: PersonaLibraryTemplate): TemplateDraft {
  return {
    displayName: template.displayName,
    handle: template.handle,
    personaType: template.personaType,
    audienceBand: template.audienceBand,
    verified: template.verified,
    bio: template.bio ?? '',
    voiceNotes: template.voiceNotes,
    backstory: template.backstory ?? '',
    avatar: template.avatar ?? null,
  }
}

export function effectiveBand(draft: TemplateDraft): AudienceBand | '' {
  return draft.audienceBand ?? typeOption(draft.personaType)?.defaultBand ?? ''
}

export function effectiveVerified(draft: TemplateDraft): boolean {
  if (draft.verified !== null) return draft.verified
  return draft.personaType === '' ? false : verificationDefaultFor(draft.personaType)
}

export interface TemplateProblems {
  readonly displayName?: string
  readonly handle?: string
  readonly personaType?: string
  readonly bio?: string
  readonly voiceNotes?: string
  readonly backstory?: string
}

export const VOICE_NOTES_REQUIRED =
  'Voice notes are required. They tell controllers and the AI how this account sounds.'

/**
 * @param storedHandle the template's CURRENT handle when editing: a handle left exactly as stored
 *   is not re-judged (a legacy handle that predates the rule must not block an unrelated edit).
 */
export function validateTemplateDraft(
  draft: TemplateDraft,
  storedHandle?: string,
): TemplateProblems {
  const text = validateDraft({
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
  })
  const handle = storedHandle !== undefined && normalizeHandle(draft.handle) === storedHandle
    ? undefined
    : handleProblem(draft.handle)
  const voiceNotes = text.voiceNotes ?? (draft.voiceNotes.trim() === '' ? VOICE_NOTES_REQUIRED : undefined)
  return {
    ...(text.displayName !== undefined ? { displayName: text.displayName } : {}),
    ...(handle !== undefined ? { handle } : {}),
    ...(draft.personaType === '' ? { personaType: 'Choose a persona type.' } : {}),
    ...(text.bio !== undefined ? { bio: text.bio } : {}),
    ...(voiceNotes !== undefined ? { voiceNotes } : {}),
    ...(text.backstory !== undefined ? { backstory: text.backstory } : {}),
  }
}

/** The create body. Call only for a draft with no problems. */
export function buildCreateBody(draft: TemplateDraft): TemplateBody | undefined {
  const band = effectiveBand(draft)
  if (draft.personaType === '' || band === '' || !PERSONA_TYPES.includes(draft.personaType)) {
    return undefined
  }
  return {
    displayName: draft.displayName.trim(),
    handle: normalizeHandle(draft.handle),
    personaType: draft.personaType,
    audienceBand: band,
    verified: effectiveVerified(draft),
    voiceNotes: draft.voiceNotes.trim(),
    ...(draft.bio.trim() !== '' ? { bio: draft.bio.trim() } : {}),
    ...(draft.backstory.trim() !== '' ? { backstory: draft.backstory.trim() } : {}),
    ...avatarFields(draft.avatar),
  }
}

/** The request member naming `avatar` (create, or the new value of a patch). */
function avatarFields(avatar: TemplateAvatar | null): Pick<
  TemplateBody,
  'avatarLibraryId' | 'avatarOrganizationMediaId'
> {
  if (avatar === null) return {}
  if (avatar.source === 'library' && avatar.libraryId !== undefined) {
    return { avatarLibraryId: avatar.libraryId }
  }
  if (avatar.source === 'upload' && avatar.mediaId !== undefined) {
    return { avatarOrganizationMediaId: avatar.mediaId }
  }
  return {}
}

/** True when two avatars are the same image (same source and id). */
function sameAvatar(a: TemplateAvatar | null, b: TemplateAvatar | null): boolean {
  if (a === null || b === null) return a === b
  return a.source === b.source && a.libraryId === b.libraryId && a.mediaId === b.mediaId
}

/** The avatar part of a merge-patch: set, switch (null the other), remove, or nothing. */
function avatarPatch(
  current: TemplateAvatar | null,
  next: TemplateAvatar | null,
): Pick<TemplateBody, 'avatarLibraryId' | 'avatarOrganizationMediaId'> {
  if (sameAvatar(current, next)) return {}
  if (next === null) {
    return current?.source === 'upload'
      ? { avatarOrganizationMediaId: null }
      : { avatarLibraryId: null }
  }
  const set = avatarFields(next)
  if (current === null || current.source === next.source) return set
  return next.source === 'library'
    ? { ...set, avatarOrganizationMediaId: null }
    : { ...set, avatarLibraryId: null }
}

function clearable(next: string, previous: string | undefined): string | null | undefined {
  const value = next.trim()
  if (value === (previous ?? '').trim()) return undefined
  return value === '' ? null : value
}

/** The merge-patch for turning `template` into `draft`: changed members only. */
export function buildPatchBody(
  template: PersonaLibraryTemplate,
  draft: TemplateDraft,
): TemplateBody {
  const band = effectiveBand(draft)
  const verified = effectiveVerified(draft)
  const bio = clearable(draft.bio, template.bio)
  const backstory = clearable(draft.backstory, template.backstory)
  const handle = normalizeHandle(draft.handle)
  return {
    ...(draft.displayName.trim() !== template.displayName
      ? { displayName: draft.displayName.trim() }
      : {}),
    ...(handle !== template.handle ? { handle } : {}),
    ...(draft.personaType !== '' && draft.personaType !== template.personaType
      ? { personaType: draft.personaType }
      : {}),
    ...(band !== '' && band !== template.audienceBand ? { audienceBand: band } : {}),
    ...(verified !== template.verified ? { verified } : {}),
    ...(draft.voiceNotes.trim() !== template.voiceNotes.trim()
      ? { voiceNotes: draft.voiceNotes.trim() }
      : {}),
    ...(bio !== undefined ? { bio } : {}),
    ...(backstory !== undefined ? { backstory } : {}),
    ...avatarPatch(template.avatar ?? null, draft.avatar),
  }
}

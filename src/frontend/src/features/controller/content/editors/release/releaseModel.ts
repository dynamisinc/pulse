/**
 * features/controller/content/editors/release/releaseModel.ts
 * ---------------------------------------------------------------------------
 * Pure helpers for the RELEASE kind editor (press-room story 13, #749). STAFF world, no UI, no
 * React.
 *
 * THE PAYLOAD (PC-1, `ReleasePayloadReader.cs`; TS twin in `@/features/press/contract`)
 *   orgPersonaId   the organization persona the release is issued as (required)
 *   inputPath      'rich' | 'attachment' | 'both' (derived here from body + PDF)
 *   contact        { name, title?, phone?, email? } | null  (name required when given)
 *   dateline       string | null
 *   document       { mediaId, fileName, sizeBytes } | null (the server re-reads name and size)
 *   boilerplate / crossPost / approval / org   NOT edited here. Every write spreads the existing
 *                  payload so a key this editor does not own (a participant author's boilerplate
 *                  or cross-post intent) survives a staff edit. `approval` and `org` are
 *                  server-owned (a write never sets them; the server overwrites a client `org`).
 * The headline and the rich body are top-level write-body fields (`headline`, `bodyHtml`).
 *
 * The server REFUSES (never repairs) over-long or control-character text, so this file strips what
 * the server would refuse and caps lengths as the controller types, and autosave never bounces on
 * a keystroke. Validation MESSAGES still come from the server (shown by the form); the readiness
 * messages here only stop Publish / Schedule opening on an empty required field.
 */

import type { ContentWriteRequest, JsonObject } from '@/features/channels/contract'
import { PRESS_LIMITS } from '@/features/press/contract'
import { bodyHasContent, plainText } from '../../article/articleModel'
import { getKnownOutlets, isReleaseBusy, newsroomFit } from './releaseOutlets'

export { plainText }

/** The contact block as the form shows it. */
export interface ReleaseContactParts {
  readonly name: string
  readonly title: string
  readonly phone: string
  readonly email: string
}

/** The PDF as the payload carries it (name and size are the server's, read back after a save). */
export interface ReleaseDocumentParts {
  readonly mediaId: string
  readonly fileName: string
  readonly sizeBytes: number
}

/** The editable parts of the release payload. */
export interface ReleasePayloadParts {
  readonly orgPersonaId: string
  readonly contact: ReleaseContactParts
  readonly dateline: string
  readonly document: ReleaseDocumentParts | null
}

export const CONTACT_LIMITS = {
  name: PRESS_LIMITS.contactNameMaxLength,
  title: PRESS_LIMITS.contactTitleMaxLength,
  phone: PRESS_LIMITS.contactPhoneMaxLength,
  email: PRESS_LIMITS.contactEmailMaxLength,
} as const
export const DATELINE_MAX = PRESS_LIMITS.datelineMaxLength

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readDocument(value: unknown): ReleaseDocumentParts | null {
  const record = asRecord(value)
  const mediaId = asText(record?.mediaId)
  if (record === null || mediaId === '') return null
  return {
    mediaId,
    fileName: asText(record.fileName),
    sizeBytes: typeof record.sizeBytes === 'number' ? record.sizeBytes : 0,
  }
}

/** Reads the form's parts out of a payload (anything unreadable shows as empty). */
export function readPayload(payload: JsonObject): ReleasePayloadParts {
  const contact = asRecord(payload.contact)
  return {
    orgPersonaId: asText(payload.orgPersonaId),
    contact: {
      name: asText(contact?.name),
      title: asText(contact?.title),
      phone: asText(contact?.phone),
      email: asText(contact?.email),
    },
    dateline: asText(payload.dateline),
    document: readDocument(payload.document),
  }
}

/** The input path the payload should carry: a PDF alone, a body alone, or both. */
export function deriveInputPath(
  hasDocument: boolean,
  bodyHtml: string,
): 'rich' | 'attachment' | 'both' {
  if (!hasDocument) return 'rich'
  return bodyHasContent(bodyHtml) ? 'both' : 'attachment'
}

/**
 * The payload for `parts`, spread over `base` so a key this editor does not own is kept. Blank
 * text counts as unset; a contact is written only once it has a name (the server refuses a
 * contact without one, so the other contact boxes are held by the form until a name is typed).
 */
export function writePayload(
  base: JsonObject,
  parts: ReleasePayloadParts,
  bodyHtml: string,
): JsonObject {
  const next: Record<string, unknown> = { ...base }
  next.orgPersonaId = parts.orgPersonaId
  next.inputPath = deriveInputPath(parts.document !== null, bodyHtml)
  const { name, title, phone, email } = parts.contact
  if (name.trim() === '') {
    next.contact = null
  } else {
    const contact: Record<string, string> = { name }
    if (title.trim() !== '') contact.title = title
    if (phone.trim() !== '') contact.phone = phone
    if (email.trim() !== '') contact.email = email
    next.contact = contact
  }
  next.dateline = parts.dateline.trim() === '' ? null : parts.dateline
  next.document = parts.document === null
    ? null
    : {
      mediaId: parts.document.mediaId,
      fileName: parts.document.fileName,
      sizeBytes: parts.document.sizeBytes,
    }
  return next as JsonObject
}

export const MESSAGES = {
  headline: 'Add a headline.',
  org: 'Choose the organization this release is issued as.',
  newsroom: 'That organization has no newsroom outlet. Use "Create a newsroom" under Issued as, '
    + 'or ask an administrator to give it one.',
  busy: 'A PDF upload or newsroom creation is still running. Wait for it to finish.',
  loading: 'Loading outlets. Try again in a moment.',
  wrongOutlet: 'This release is filed under a different organization\'s newsroom.',
} as const

/**
 * The problems that stop Publish or Schedule, each in words a controller can act on. The minimum
 * is a headline and an organization (a headline-only release is allowed: Q-23). The outlet is the
 * org's newsroom, set when the org is chosen, so a missing outlet means the org has none.
 */
export function releaseProblems(draft: ContentWriteRequest): string[] {
  const problems: string[] = []
  if (isReleaseBusy()) problems.push(MESSAGES.busy)
  if (draft.headline.trim() === '') problems.push(MESSAGES.headline)
  const org = readPayload(draft.payload).orgPersonaId
  if (org === '') problems.push(MESSAGES.org)
  else if (draft.outletId === '') problems.push(MESSAGES.newsroom)
  else {
    // The server never checks that the outlet is the org's newsroom (CR-001), so this does.
    const known = getKnownOutlets()
    // Not loaded (or the form is not mounted): the fit cannot be judged, so it is not ready.
    const fit = known === null ? 'unknown' : newsroomFit(known, org, draft.outletId)
    if (fit === 'unknown') problems.push(MESSAGES.loading)
    else if (fit === 'no-newsroom') problems.push(MESSAGES.newsroom)
    else if (fit === 'wrong-outlet') problems.push(MESSAGES.wrongOutlet)
  }
  return problems
}

/** `isReadyToPublish` for the registry. */
export function releaseReadiness(
  draft: ContentWriteRequest,
): { readonly ready: boolean, readonly message?: string } {
  const problems = releaseProblems(draft)
  return problems.length === 0 ? { ready: true } : { ready: false, message: problems.join(' ') }
}

/** "1.4 MB" style size for the attachment line. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

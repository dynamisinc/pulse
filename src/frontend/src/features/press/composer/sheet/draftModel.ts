/**
 * features/press/composer/sheet/draftModel.ts
 * ---------------------------------------------------------------------------
 * The composer's DRAFT MODEL (press-room story 07, #743): the local, editable
 * fields on the sheet, and the pure functions that move them to and from the
 * wire (`ReleaseAuthorDto` in, `ReleaseWriteRequest` out) and that describe how
 * two copies differ (the 409 prompt). No React, no I/O; unit-tested.
 *
 * "Meaningful" is the autosave gate: a blank sheet is never saved (opening
 * "New release" and walking away must not litter the org with empty drafts).
 *
 * World: participant. No UI.
 */

import type { ContentMediaDto } from '@/features/channels/contract'
import type {
  ReleaseAuthorDto,
  ReleaseContactDto,
  ReleaseDocumentDto,
  ReleaseOrgDto,
} from '../../contract'
import type { PressImageInput, ReleaseWriteBody } from '../../data/pressWriteBody'

/** One image on the sheet. `alt` is prompted for, never required (D4-001). */
export interface SheetImage {
  readonly mediaId: string
  readonly url: string
  readonly width: number | null
  readonly height: number | null
  readonly alt: string
}

/**
 * `contactOverride` value for an EXPLICIT "no media contact" (the PIO cleared the org's default).
 * It survives a reload: a saved release with no contact under an org that has a default contact
 * reads back as this, not as "follow the org".
 */
export const NO_CONTACT = 'none' as const

/** Everything the PIO can edit on the sheet. */
export interface DraftFields {
  readonly orgPersonaId: string
  readonly headline: string
  /** The body as the editor emits it (the rich-tables profile); '' when empty. */
  readonly bodyHtml: string
  readonly dateline: string
  /** `null` = follow the org's default contact (swaps with the org). */
  readonly contactOverride: ReleaseContactDto | typeof NO_CONTACT | null
  readonly document: ReleaseDocumentDto | null
  readonly images: readonly SheetImage[]
}

/** The release states a PIO may still edit on the sheet. */
export function isEditableState(state: ReleaseAuthorDto['state']): boolean {
  return state === 'draft' || state === 'returned'
}

function imageOf(media: ContentMediaDto): SheetImage {
  return {
    mediaId: media.id,
    url: media.url,
    width: media.width,
    height: media.height,
    alt: media.alt,
  }
}

function sameContact(a: ReleaseContactDto | null, b: ReleaseContactDto | null): boolean {
  if (a === null || b === null) return a === b
  return a.name === b.name && a.title === b.title && a.phone === b.phone && a.email === b.email
}

function contactOverrideOf(
  contact: ReleaseContactDto | null,
  org: ReleaseOrgDto | undefined,
): ReleaseContactDto | typeof NO_CONTACT | null {
  const fallback = org?.letterhead.defaultContact ?? null
  if (sameContact(contact, fallback)) return null
  return contact === null ? NO_CONTACT : contact
}

/** The sheet's fields for a release read from the server. */
export function fieldsFromRelease(
  release: ReleaseAuthorDto,
  org: ReleaseOrgDto | undefined,
): DraftFields {
  const contact = release.payload.contact
  return {
    orgPersonaId: release.orgPersonaId,
    headline: release.headline,
    bodyHtml: release.bodyHtml,
    dateline: release.payload.dateline ?? '',
    // A contact equal to the org default is "following the org".
    contactOverride: contactOverrideOf(contact, org),
    document: release.payload.document,
    images: release.media.filter(m => m.kind === 'image').map(imageOf),
  }
}

/** A blank sheet for `org`. */
export function blankFields(org: ReleaseOrgDto): DraftFields {
  return {
    orgPersonaId: org.personaId,
    headline: '',
    bodyHtml: '',
    dateline: '',
    contactOverride: null,
    document: null,
    images: [],
  }
}

/** "Kestrel County EM" -> "KC". */
export function monogramOf(name: string): string {
  const letters = name.split(/\s+/).filter(Boolean).map(word => word.charAt(0).toUpperCase())
  return (letters.slice(0, 2).join('') || '?')
}

/** The contact block as it is shown and sent: the override, else the org's default. */
export function effectiveContact(
  fields: DraftFields,
  org: ReleaseOrgDto,
): ReleaseContactDto | null {
  if (fields.contactOverride === NO_CONTACT) return null
  return fields.contactOverride ?? org.letterhead.defaultContact
}

/** A contact needs a name to be a contact (PC-1); a nameless one is not sent. */
function sendableContact(contact: ReleaseContactDto | null): ReleaseContactDto | null {
  return contact === null || contact.name.trim() === '' ? null : contact
}

/** Whether there is anything worth saving (the autosave gate). */
export function isMeaningful(fields: DraftFields): boolean {
  return (
    fields.headline.trim() !== '' ||
    fields.bodyHtml !== '' ||
    fields.dateline.trim() !== '' ||
    fields.contactOverride !== null ||
    fields.document !== null ||
    fields.images.length > 0
  )
}

/**
 * The `POST` / `PUT` body for `fields` (no exercise id, origin or human: COR-001, COR-018).
 *
 * IMAGES (story 04's contract): an image with alt text goes in `images` `{ mediaId, alt }` (a new
 * image, or a re-described one); an image the server already holds and that has no alt text
 * stays in `imageMediaIds`; a NEW image still without alt is held back, on the sheet only, until
 * its description is typed (the server refuses a new image without one, and a made-up alt would
 * be worse than none). The sheet says so beside the image.
 */
export function toWriteRequest(
  fields: DraftFields,
  org: ReleaseOrgDto,
  version: number,
  attachedAlt: ReadonlyMap<string, string> = new Map<string, string>(),
): ReleaseWriteBody {
  const dateline = fields.dateline.trim()
  const described = fields.images.filter(image => image.alt.trim() !== '')
  // An image the server holds whose alt was CLEARED keeps its last saved alt (held, not erased).
  const heldAlt = fields.images.flatMap((image): PressImageInput[] => {
    const saved = attachedAlt.get(image.mediaId)
    return image.alt.trim() === '' && saved !== undefined && saved.trim() !== ''
      ? [{ mediaId: image.mediaId, alt: saved.trim() }]
      : []
  })
  const kept = fields.images.filter(
    image => image.alt.trim() === '' && attachedAlt.has(image.mediaId)
      && (attachedAlt.get(image.mediaId) ?? '').trim() === '',
  )
  return {
    orgPersonaId: org.personaId,
    headline: fields.headline,
    bodyHtml: fields.bodyHtml,
    contact: sendableContact(effectiveContact(fields, org)),
    dateline: dateline === '' ? null : dateline,
    documentMediaId: fields.document?.mediaId ?? null,
    imageMediaIds: kept.map(image => image.mediaId),
    images: [
      ...described.map(image => ({ mediaId: image.mediaId, alt: image.alt.trim() })),
      ...heldAlt,
    ],
    version,
  }
}

/** The media id -> saved alt of the images the server holds on `release` (for `toWriteRequest`). */
export function attachedAltOf(release: ReleaseAuthorDto | null): Map<string, string> {
  return new Map((release?.media ?? []).filter(m => m.kind === 'image').map(m => [m.id, m.alt]))
}

/** New images still without alt text: held on the sheet, not yet saved (story 08 should warn). */
export function heldImageCount(fields: DraftFields, release: ReleaseAuthorDto | null): number {
  const attached = attachedAltOf(release)
  return fields.images.filter(image => image.alt.trim() === '' && !attached.has(image.mediaId)).length
}

// --- the publishable rule (D4-001) ----------------------------------------------

export const HEADLINE_REQUIRED_REASON = 'Add a headline to release this.'
export const NO_BODY_NOTE = 'This release has no body or attachment. It will go out as a headline only.'

/** Why release is blocked, or null. The headline is the ONLY required input. */
export function blockedReason(fields: DraftFields): string | null {
  return fields.headline.trim() === '' ? HEADLINE_REQUIRED_REASON : null
}

/** The non-blocking note for a headline-only release, or null. */
export function headlineOnlyNote(fields: DraftFields): string | null {
  const hasHeadline = fields.headline.trim() !== ''
  return hasHeadline && fields.bodyHtml === '' && fields.document === null ? NO_BODY_NOTE : null
}

// --- 409: what changed ----------------------------------------------------------

export type ChangedField = 'headline' | 'body' | 'dateline' | 'contact' | 'attachment' | 'images'

export const CHANGED_FIELD_LABEL: Readonly<Record<ChangedField, string>> = {
  headline: 'the headline',
  body: 'the body',
  dateline: 'the dateline',
  contact: 'the media contact',
  attachment: 'the PDF attachment',
  images: 'the images',
}

/**
 * Alt text as the server would keep it. APPROXIMATES its `PostSanitizer` (tags stripped,
 * trimmed); it does not reproduce entity handling.
 */
const plainAlt = (alt: string) => alt.replace(/<[^>]*>/g, '').trim()

/**
 * A different set of images (order is the server's: it lists described ones first), or a
 * description typed here that they do not hold. A blank alt here is never "typed work".
 */
function imagesDiffer(mine: readonly SheetImage[], theirs: readonly SheetImage[]): boolean {
  const saved = new Map(theirs.map(image => [image.mediaId, plainAlt(image.alt)]))
  const ids = new Set(mine.map(image => image.mediaId))
  if (ids.size !== saved.size) return true
  return mine.some(image => {
    const theirAlt = saved.get(image.mediaId)
    const alt = plainAlt(image.alt)
    return theirAlt === undefined || (alt !== '' && alt !== theirAlt)
  })
}

/** The sheet fields where `mine` and the server's `theirs` disagree. */
export function describeChanges(
  mine: DraftFields,
  theirs: ReleaseAuthorDto,
  org: ReleaseOrgDto | undefined,
): ChangedField[] {
  const other = fieldsFromRelease(theirs, org)
  const changed: ChangedField[] = []
  if (mine.headline.trim() !== other.headline.trim()) changed.push('headline')
  if (mine.bodyHtml.trim() !== other.bodyHtml.trim()) changed.push('body')
  if (mine.dateline.trim() !== other.dateline.trim()) changed.push('dateline')
  if (!sameContact(effectiveContactOrNull(mine, org), effectiveContactOrNull(other, org))) changed.push('contact')
  if ((mine.document?.mediaId ?? null) !== (other.document?.mediaId ?? null)) changed.push('attachment')
  if (imagesDiffer(mine.images, other.images)) changed.push('images')
  return changed
}

function effectiveContactOrNull(fields: DraftFields, org: ReleaseOrgDto | undefined) {
  if (fields.contactOverride === NO_CONTACT) return null
  return fields.contactOverride ?? org?.letterhead.defaultContact ?? null
}

/** Plain text of a (server-sanitized) body, for a short "their version" preview. Inert parse. */
export function bodyPreview(html: string, max = 240): string {
  if (html === '' || typeof DOMParser === 'undefined') return ''
  const text = (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > max ? `${text.slice(0, max - 1)}\u2026` : text
}

/**
 * "1.2 MB", "340 KB": file sizes on the attachment chip (decimal units, like the OS file
 * dialog).
 */
export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`
  return `${(bytes / 1_000_000).toFixed(1)} MB`
}

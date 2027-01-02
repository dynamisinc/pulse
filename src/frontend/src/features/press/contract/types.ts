/**
 * features/press/contract/types.ts
 * ---------------------------------------------------------------------------
 * PC-1 / PC-2 wire shapes (press-room story 01, #738). The TS twin of
 * `Features/Press/Contracts/ReleasePayloadDtos.cs` + `ReleaseAuthorDtos.cs`,
 * field for field. Each type has a `*_KEYS` list checked EXHAUSTIVE against the
 * type at compile time (`wireKeys`, from the channels contract), and every list
 * is pinned to `pressWireContract.json`, which the C# suite also reads.
 *
 * Conventions (FC-3): camelCase keys, string ids, nullable fields (C# `T?`)
 * present and `null`, never omitted; every instant is a SCENARIO-time ISO string
 * (COR-053); every URL host-relative. Media is FC-3's `ContentMediaDto`; an
 * author-view revision is FC-3's `ContentRevisionDto`, imported and extended
 * with `revisedBy` (story 11), never copied.
 *
 * XC-002: the participant shapes (`ReleaseParticipantPayloadDto`,
 * `ReleaseOrgRefDto`, `ReleaseContactDto`, `ReleaseDocumentDto`) never carry
 * `crossPost`, `approval`, `inputPath`, `boilerplate` or a persona id. The
 * author shapes are for the humans who may release as the org only.
 *
 * World: both (types only). No React, no MUI.
 */

import { wireKeys } from '@/features/channels/contract'
import type { ContentMediaDto, ContentRevisionDto } from '@/features/channels/contract'
import type { InputPath, ReleaseState } from './vocabulary'

// --- participant-safe parts (PC-1) --------------------------------------------

/** A release's press contact block. */
export interface ReleaseContactDto {
  readonly name: string
  readonly title: string | null
  readonly phone: string | null
  readonly email: string | null
}
export const RELEASE_CONTACT_KEYS = wireKeys<ReleaseContactDto>()(['name', 'title', 'phone', 'email'])

/** A release's download-only PDF attachment (name and size stamped by the server). */
export interface ReleaseDocumentDto {
  readonly mediaId: string
  readonly fileName: string
  readonly sizeBytes: number
}
export const RELEASE_DOCUMENT_KEYS = wireKeys<ReleaseDocumentDto>()(['mediaId', 'fileName', 'sizeBytes'])

/** The publishing organization as a participant sees it (no persona id). */
export interface ReleaseOrgRefDto {
  readonly name: string
  /** The org newsroom outlet id (the letterhead reference), or null before one exists. */
  readonly outletId: string | null
}
export const RELEASE_ORG_REF_KEYS = wireKeys<ReleaseOrgRefDto>()(['name', 'outletId'])

/** `ChannelContentDto.payload` for kind `release` on a participant read. */
export interface ReleaseParticipantPayloadDto {
  readonly org: ReleaseOrgRefDto
  readonly contact: ReleaseContactDto | null
  readonly dateline: string | null
  readonly document: ReleaseDocumentDto | null
}
export const RELEASE_PARTICIPANT_PAYLOAD_KEYS = wireKeys<ReleaseParticipantPayloadDto>()([
  'org', 'contact', 'dateline', 'document',
])

// --- author world (PC-2) --------------------------------------------------------

/** A draft's cross-post intent (the composer's checkbox state). Author-only. */
export interface ReleaseCrossPostDto {
  readonly text: string | null
}
export const RELEASE_CROSS_POST_KEYS = wireKeys<ReleaseCrossPostDto>()(['text'])

/** The author/org-mate projection of a release payload (never the `approval` block). */
export interface ReleaseAuthorPayloadDto {
  readonly orgPersonaId: string
  readonly inputPath: InputPath
  readonly contact: ReleaseContactDto | null
  readonly dateline: string | null
  readonly document: ReleaseDocumentDto | null
  readonly boilerplate: string | null
  readonly crossPost: ReleaseCrossPostDto | null
}
export const RELEASE_AUTHOR_PAYLOAD_KEYS = wireKeys<ReleaseAuthorPayloadDto>()([
  'orgPersonaId', 'inputPath', 'contact', 'dateline', 'document', 'boilerplate', 'crossPost',
])

/** An org's letterhead defaults: neutral (all null) when none are configured. */
export interface ReleaseLetterheadDto {
  readonly logo: ContentMediaDto | null
  readonly address: string | null
  readonly defaultContact: ReleaseContactDto | null
}
export const RELEASE_LETTERHEAD_KEYS = wireKeys<ReleaseLetterheadDto>()(['logo', 'address', 'defaultContact'])

/** `GET /api/press/orgs` entry: an organization the signed-in human may release as. */
export interface ReleaseOrgDto {
  readonly personaId: string
  readonly outletId: string
  readonly name: string
  /** With its leading `@`. */
  readonly handle: string
  readonly pairedHandle: string | null
  readonly letterhead: ReleaseLetterheadDto
  readonly approvalRequired: boolean
}
export const RELEASE_ORG_KEYS = wireKeys<ReleaseOrgDto>()([
  'personaId', 'outletId', 'name', 'handle', 'pairedHandle', 'letterhead', 'approvalRequired',
])

/** Who last edited a release (display name only, own org only). */
export interface ReleaseLastEditedByDto {
  readonly displayName: string
}
export const RELEASE_LAST_EDITED_BY_KEYS = wireKeys<ReleaseLastEditedByDto>()(['displayName'])

/** The approver's return note on a `returned` release. */
export interface ReleaseReturnNoteDto {
  readonly text: string
  readonly byDisplayName: string
  /** Scenario time, ISO-8601 with offset. */
  readonly scenarioTime: string
}
export const RELEASE_RETURN_NOTE_KEYS = wireKeys<ReleaseReturnNoteDto>()([
  'text', 'byDisplayName', 'scenarioTime',
])

/**
 * The author's notice that a scheduled publish was refused and the release went
 * back to draft. Only the scenario time it was due: the reason is staff-only
 * (XC-002) and never sent.
 */
export interface ReleaseScheduleRefusedDto {
  /** Scenario time the release was scheduled for, ISO-8601 with offset. */
  readonly dueScenarioTime: string
}
export const RELEASE_SCHEDULE_REFUSED_KEYS = wireKeys<ReleaseScheduleRefusedDto>()(['dueScenarioTime'])

/**
 * One visible revision (`update` / `correction`) in the author view (story 11):
 * FC-3's `ContentRevisionDto` plus who revised it, as a display name. `revisedBy`
 * is null when the reviser has no participant account (a staff member or
 * controller): never an id, never a staff identity.
 */
export interface ReleaseRevisionDto extends ContentRevisionDto {
  readonly revisedBy: ReleaseLastEditedByDto | null
}
export const RELEASE_REVISION_KEYS = wireKeys<ReleaseRevisionDto>()([
  'number', 'kind', 'scenarioTime', 'note', 'revisedBy',
])

/**
 * `GET /api/press/releases/{id}/revisions/{number}` (story 11): one earlier
 * version of a release, for "Previous versions". Org members only; anyone
 * else, any other exercise, and any number that is not a VISIBLE revision of
 * the release is a bare 404.
 *
 * The sheet fields (`headline`, `bodyHtml`, `contact`, `document`) are the
 * wording revision `number` REPLACED: each entry in `ReleaseAuthorDto.revisions`
 * opens the wording that visible revision replaced, and the current
 * `ReleaseAuthorDto` is the latest. `scenarioTime`, `note` and
 * `revisedBy` describe revision `number` itself: when, why and by whom that
 * wording was replaced.
 */
export interface ReleaseRevisionVersionDto {
  readonly number: number
  readonly kind: ContentRevisionDto['kind']
  /** Scenario time of the revision, ISO-8601 with offset. */
  readonly scenarioTime: string
  readonly note: string | null
  readonly revisedBy: ReleaseLastEditedByDto | null
  readonly headline: string
  /** Sanitized server-side; render only through `SanitizedBody`. Possibly empty. */
  readonly bodyHtml: string
  readonly contact: ReleaseContactDto | null
  readonly document: ReleaseDocumentDto | null
}
export const RELEASE_REVISION_VERSION_KEYS = wireKeys<ReleaseRevisionVersionDto>()([
  'number', 'kind', 'scenarioTime', 'note', 'revisedBy', 'headline', 'bodyHtml', 'contact', 'document',
])

/** `GET /api/press/releases[/{id}]`: the author/org-mate view of one release. */
export interface ReleaseAuthorDto {
  readonly id: string
  readonly orgPersonaId: string
  readonly state: ReleaseState
  readonly headline: string
  /** Sanitized server-side; render only through `SanitizedBody`. Possibly empty. */
  readonly bodyHtml: string
  readonly payload: ReleaseAuthorPayloadDto
  readonly media: readonly ContentMediaDto[]
  /** The embargo time while `scheduled`, else null (scenario time). */
  readonly scheduledScenarioTime: string | null
  readonly updatedScenarioTime: string | null
  readonly lastEditedBy: ReleaseLastEditedByDto | null
  readonly returnNote: ReleaseReturnNoteDto | null
  /**
   * Set while a `draft` is one whose scheduled publish was refused and nothing has
   * happened to it since (no new schedule, publish or approval request); else null.
   * Optional: an older server omits it.
   */
  readonly scheduleRefused?: ReleaseScheduleRefusedDto | null
  /** Host-relative `/press/{org-slug}/{slug}`, or null before the slug exists. */
  readonly permalink: string | null
  /** The optimistic-concurrency version a PUT echoes back (stale = 409). */
  readonly version: number
  /** Visible revisions, oldest first, each with its reviser (story 11). */
  readonly revisions: readonly ReleaseRevisionDto[]
}
export const RELEASE_AUTHOR_KEYS = wireKeys<ReleaseAuthorDto>()([
  'id', 'orgPersonaId', 'state', 'headline', 'bodyHtml', 'payload', 'media', 'scheduledScenarioTime',
  'updatedScenarioTime', 'lastEditedBy', 'returnNote', 'scheduleRefused', 'permalink', 'version', 'revisions',
])

/**
 * One image on a write (story 04, additive): an uploaded image's media id and
 * its alt text (NFR-001). A NEW image must carry non-empty alt text.
 */
export interface ReleaseImageWriteDto {
  readonly mediaId: string | null
  readonly alt: string | null
}
export const RELEASE_IMAGE_WRITE_KEYS = wireKeys<ReleaseImageWriteDto>()(['mediaId', 'alt'])

/**
 * `POST` / `PUT /api/press/releases[/{id}]` body. Never an exercise id, origin
 * or acting human: the server takes those from the session (COR-001, COR-018).
 *
 * A PUT is a FULL REPLACE of the composer's fields: send every field every
 * time. A null `contact` clears the contact block, a missing `documentMediaId`
 * detaches the document, and an image not listed in `images` / `imageMediaIds`
 * is removed. The server carries forward what the composer does not own:
 * `boilerplate`, `crossPost`, the org (`orgPersonaId` never changes on a PUT)
 * and the outlet. On a create, a null `contact` is prefilled from the
 * org's letterhead.
 *
 * A create that COMMITTED but whose release could not be shown answers 500
 * (ProblemDetails, no `detail`) with an `id` extension naming the new release
 * and a `Location: /api/press/releases/{id}` header. Do NOT retry the POST
 * (that files another draft): adopt the id and continue with PUT. A 500
 * without `id` wrote nothing that survives, so the create may be retried.
 */
export interface ReleaseWriteRequest {
  readonly orgPersonaId: string | null
  readonly headline: string | null
  /** Untrusted; sanitized server-side. */
  readonly bodyHtml: string | null
  readonly contact: ReleaseContactDto | null
  readonly dateline: string | null
  readonly documentMediaId: string | null
  /** Image ids ALREADY on the release (they keep their stored alt); a new id here is a 400. */
  readonly imageMediaIds: readonly string[]
  /** The images with their alt text, in order: how the composer attaches a NEW image (story 04). */
  readonly images: readonly ReleaseImageWriteDto[]
  /** The version a PUT edits (0 on create). */
  readonly version: number
}
export const RELEASE_WRITE_KEYS = wireKeys<ReleaseWriteRequest>()([
  'orgPersonaId', 'headline', 'bodyHtml', 'contact', 'dateline', 'documentMediaId', 'imageMediaIds', 'images',
  'version',
])

/** Every pinned shape's key list, by its golden-file name. */
export const PRESS_WIRE_SHAPE_KEYS = {
  ReleaseContactDto: RELEASE_CONTACT_KEYS,
  ReleaseDocumentDto: RELEASE_DOCUMENT_KEYS,
  ReleaseOrgRefDto: RELEASE_ORG_REF_KEYS,
  ReleaseParticipantPayloadDto: RELEASE_PARTICIPANT_PAYLOAD_KEYS,
  ReleaseCrossPostDto: RELEASE_CROSS_POST_KEYS,
  ReleaseAuthorPayloadDto: RELEASE_AUTHOR_PAYLOAD_KEYS,
  ReleaseOrgDto: RELEASE_ORG_KEYS,
  ReleaseLetterheadDto: RELEASE_LETTERHEAD_KEYS,
  ReleaseLastEditedByDto: RELEASE_LAST_EDITED_BY_KEYS,
  ReleaseReturnNoteDto: RELEASE_RETURN_NOTE_KEYS,
  ReleaseScheduleRefusedDto: RELEASE_SCHEDULE_REFUSED_KEYS,
  ReleaseAuthorDto: RELEASE_AUTHOR_KEYS,
  ReleaseWriteRequest: RELEASE_WRITE_KEYS,
  ReleaseImageWriteDto: RELEASE_IMAGE_WRITE_KEYS,
  ReleaseRevisionDto: RELEASE_REVISION_KEYS,
  ReleaseRevisionVersionDto: RELEASE_REVISION_VERSION_KEYS,
} as const

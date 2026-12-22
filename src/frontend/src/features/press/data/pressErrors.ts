/**
 * features/press/data/pressErrors.ts
 * ---------------------------------------------------------------------------
 * The typed failures of the press author API (press-room story 07, #743). The
 * data layer turns an axios failure into one of these so the composer reasons
 * about WHAT happened (not allowed, a version conflict, a refused PDF) and never
 * renders a raw transport error to a participant (NFR-004, in-fiction copy only).
 *
 * World: participant (data only). No React, no MUI.
 */

import { isAxiosError } from 'axios'
import type { ReleaseAuthorDto } from '../contract'

/**
 * A press route answered something other than success (status kept for the callers that branch).
 */
export class PressApiError extends Error {
  readonly status: number | null
  /** The server's `Retry-After`, in ms (capped), when it sent one. */
  readonly retryAfterMs: number | null

  constructor(message: string, status: number | null, retryAfterMs: number | null = null) {
    super(message)
    this.name = 'PressApiError'
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
}

/** A body that is not the shape the contract promises (fail closed, never a blind cast). */
export class PressContractError extends PressApiError {
  constructor(what: string) {
    super(`The press service answered with an unexpected ${what}.`, null)
    this.name = 'PressContractError'
  }
}

/**
 * `PUT /api/press/releases/{id}` with a stale `version` (409). `current` is the server's copy,
 * if sent.
 */
export class ReleaseConflictError extends PressApiError {
  readonly current: ReleaseAuthorDto | null

  constructor(current: ReleaseAuthorDto | null) {
    super('Someone else changed this release.', 409)
    this.name = 'ReleaseConflictError'
    this.current = current
  }
}

/**
 * `POST /api/press/releases` that COMMITTED but whose release could not be read back: story 04
 * answers 500 (ProblemDetails, no `detail`) with an `id` extension and a `Location` header. The
 * draft EXISTS. Never POST again (that files a second draft): adopt `id` and continue with PUT.
 * A 500 without an id wrote nothing, so that one may be retried as any server error.
 */
export class ReleaseCommittedError extends PressApiError {
  readonly id: string

  constructor(id: string) {
    super('The draft was created but could not be read back.', 500)
    this.name = 'ReleaseCommittedError'
    this.id = id
  }
}

/**
 * A 500 on create that CARRIES an id (body) or a Location but not a usable one. Whether the draft
 * was written is unknown, so the composer never POSTs again on its own: it asks for a reload.
 */
export class ReleaseCommitUnknownError extends PressApiError {
  constructor() {
    super('The draft may have been created.', 500)
    this.name = 'ReleaseCommitUnknownError'
  }
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Any origin is accepted on purpose: only the Guid is used, against the shared client's own
// base URL. Anchored on the path: optional origin, optional `/api`, then `/press/releases/{id}`.
const LOCATION_ID
  = /^(?:https?:\/\/[^/]+)?(?:\/api)?\/press\/releases\/([0-9a-fA-F-]{36})\/?(?:[?#]|$)/

interface CreateFailure {
  /** A valid new release id, when the 500 names one. */
  readonly id: string | null
  /** The 500 named an id or a Location, but not a usable one: committed state unknown. */
  readonly unknown: boolean
}

/**
 * Reads a 500 on create (story 04): a valid Guid `id` extension, else a Location header
 * `/press/releases/{guid}`. An id or Location that is present but not valid is `unknown`; a 500
 * that names neither wrote nothing and is retried like any server error. Never decoded: an id
 * is a Guid or it is not one.
 */
export function readCreateFailure(error: unknown): CreateFailure {
  const response = (error as {
    response?: { status?: unknown, data?: unknown, headers?: Record<string, unknown> }
  } | null)?.response
  const none: CreateFailure = { id: null, unknown: false }
  if (response?.status !== 500) return none
  const data = response.data
  const record = typeof data === 'object' && data !== null ? (data as { id?: unknown }) : null
  const bodyId = record?.id
  if (typeof bodyId === 'string' && GUID.test(bodyId)) return { id: bodyId, unknown: false }
  const location = response.headers?.location
  const hasLocation = typeof location === 'string' && location !== ''
  if (hasLocation) {
    const captured = LOCATION_ID.exec(location)?.[1]
    if (captured !== undefined && GUID.test(captured)) return { id: captured, unknown: false }
  }
  return { id: null, unknown: (record !== null && 'id' in record) || hasLocation }
}

/** Why a PDF was refused (story 02): the composer shows `message`, never the raw error. */
export type DocumentRejection = 'too-large' | 'not-pdf' | 'unsafe' | 'not-allowed' | 'failed'

export class PressDocumentError extends PressApiError {
  readonly reason: DocumentRejection

  constructor(reason: DocumentRejection, status: number | null) {
    super(DOCUMENT_REJECTION_TEXT[reason], status)
    this.name = 'PressDocumentError'
    this.reason = reason
  }
}

/** Readable reasons, in the wire's voice (no platform words, no raw status). */
export const DOCUMENT_REJECTION_TEXT: Readonly<Record<DocumentRejection, string>> = {
  'too-large': 'That PDF is too large to attach (the limit is 20 MB). Choose a smaller file.',
  'not-pdf': 'That file is not a PDF. Choose a PDF to attach.',
  unsafe:
    'That PDF has active content (scripts, launch actions or embedded files) and cannot be attached. '
    + 'Save a flat copy and try again.',
  'not-allowed': 'Your account cannot attach documents to this release.',
  failed: 'The PDF could not be attached. Check the connection and try again.',
}

/** The HTTP status of an axios failure (or of anything shaped like one), else null. */
export function statusOf(error: unknown): number | null {
  if (isAxiosError(error)) return error.response?.status ?? null
  const status = (error as { response?: { status?: unknown } } | null)?.response?.status
  return typeof status === 'number' ? status : null
}

/** Maps a document-upload failure to the typed, readable error. */
export function toDocumentError(error: unknown): PressDocumentError {
  const status = statusOf(error)
  switch (status) {
    case 413: return new PressDocumentError('too-large', status)
    case 415: return new PressDocumentError('not-pdf', status)
    case 422: return new PressDocumentError('unsafe', status)
    case 401:
    case 403: return new PressDocumentError('not-allowed', status)
    default: return new PressDocumentError('failed', status)
  }
}

/**
 * Why a draft save was REFUSED (a 4xx other than 409), in the wire's voice. These do not heal by
 * retrying on every keystroke, so the composer shows the reason and waits for an explicit Retry.
 */
export function saveRejectionText(status: number | null): string {
  switch (status) {
    case 400: return 'The wire could not accept this draft. Check the headline, contact and attachments, then retry.'
    case 401:
    case 403: return 'Your account cannot save releases for this organization.'
    case 404: return 'This release is no longer available to save.'
    case 413: return 'Something on the sheet is too large to save. Remove the last attachment or image and retry.'
    case 422: return 'Something on the sheet was not accepted. Remove the last attachment or image and retry.'
    default: return 'This draft was not accepted. Check the sheet, then retry.'
  }
}

/** A refusal that retrying the same body will not cure (4xx, but not a version conflict). */
export function isSaveRejection(error: unknown): error is PressApiError {
  return error instanceof PressApiError
    && error.status !== null && error.status >= 400 && error.status < 500
    && error.status !== 409 && !TRANSIENT_STATUSES.has(error.status)
}

/** Refusals that pass: a timeout, paused writes (423 / 503) and the write rate limit (429). */
const TRANSIENT_STATUSES: ReadonlySet<number> = new Set([408, 423, 429, 503])

/** Readable copy for a transient refusal (the text stays on the sheet and is retried), or null. */
export function transientSaveText(status: number | null, retryArmed: boolean): string | null {
  // Promise a retry only when one is actually scheduled; otherwise point at Retry.
  const tail = retryArmed ? 'Trying again shortly.' : 'Your text is kept. Choose Retry.'
  switch (status) {
    case 429: return `The wire is busy. ${tail}`
    case 423:
    case 503: return `Saving is paused right now. ${tail}`
    case 408: return `The connection timed out. ${tail}`
    default: return null
  }
}

const RETRY_AFTER_CAP_MS = 30_000

/** `Retry-After` (delta-seconds form) of an axios failure, in ms, capped; null when absent. */
export function retryAfterMsOf(error: unknown): number | null {
  const headers = (error as { response?: { headers?: Record<string, unknown> } } | null)
    ?.response?.headers
  const raw = headers?.['retry-after']
  const seconds = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : Number.NaN
  return Number.isFinite(seconds) && seconds >= 0
    ? Math.min(seconds * 1000, RETRY_AFTER_CAP_MS)
    : null
}

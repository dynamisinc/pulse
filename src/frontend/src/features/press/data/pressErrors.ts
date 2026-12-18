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

/** A press route answered something other than success (status kept for the callers that branch). */
export class PressApiError extends Error {
  readonly status: number | null

  constructor(message: string, status: number | null) {
    super(message)
    this.name = 'PressApiError'
    this.status = status
  }
}

/** A body that is not the shape the contract promises (fail closed, never a blind cast). */
export class PressContractError extends PressApiError {
  constructor(what: string) {
    super(`The press service answered with an unexpected ${what}.`, null)
    this.name = 'PressContractError'
  }
}

/** `PUT /api/press/releases/{id}` with a stale `version` (409). `current` is the server's copy, if sent. */
export class ReleaseConflictError extends PressApiError {
  readonly current: ReleaseAuthorDto | null

  constructor(current: ReleaseAuthorDto | null) {
    super('Someone else changed this release.', 409)
    this.name = 'ReleaseConflictError'
    this.current = current
  }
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

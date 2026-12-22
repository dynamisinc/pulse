/**
 * features/controller/content/editors/release/releaseDocument.ts
 * ---------------------------------------------------------------------------
 * The release editor's PDF client (press-room story 13; story 02's staff rule). STAFF world, no
 * UI. No exercise id, persona id or human id is ever sent: the server stamps the exercise from the
 * staff session and binds the asset to the uploader (COR-001).
 *
 *   uploadReleaseDocument(file)   `POST /api/media/documents` (multipart, field `file`) ->
 *                                 `{ mediaId, fileName, sizeBytes, url }`
 *   fetchReleaseDocument(mediaId) `GET /api/media/documents/{id}` -> the same, with a fresh
 *                                 download `url` (a signed, attachment-disposition link: a
 *                                 download, never an inline preview)
 *
 * MOCK. `USE_MOCK_DATA` (the one flip point, `@/core/config/mockData`) serves an in-memory
 * registry with an object URL, so the editor works in `npm run dev` with no backend. The mock does
 * not read the file's bytes; the server sniffs the real ones (the client check is type and size
 * only, for fast feedback).
 *
 * The server's refusals may carry a body (ProblemDetails), but this never shows it: errors are
 * mapped from the status alone to fixed messages, never from a raw response.
 */

import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'

/** `Media:Upload:DocumentMaxBytes` default (story 02): 20 MiB. */
export const DOCUMENT_MAX_BYTES = 20 * 1024 * 1024

export interface ReleaseDocumentAsset {
  readonly mediaId: string
  readonly fileName: string
  readonly sizeBytes: number
  /** A download link (attachment disposition). */
  readonly url: string
}

export const DOCUMENT_ERRORS = {
  notPdf: 'Attach a PDF file.',
  empty: 'That file is empty.',
  tooLarge: 'That PDF is larger than 20 MB.',
  unsupported: 'The server did not accept that file as a PDF.',
  scanned: 'The server refused that PDF because it contains active content.',
  refused: 'The PDF could not be attached. Check your role and try again.',
  rateLimited: 'Too many uploads in a short time. Wait a moment, then try again.',
  failed: 'The PDF could not be uploaded. Try again.',
} as const

export class DocumentUploadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DocumentUploadError'
  }
}

/** The client-side check (type and size only; the server sniffs the bytes). `null` when fine. */
export function checkPdf(file: File): string | null {
  const looksPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
  if (!looksPdf) return DOCUMENT_ERRORS.notPdf
  if (file.size === 0) return DOCUMENT_ERRORS.empty
  if (file.size > DOCUMENT_MAX_BYTES) return DOCUMENT_ERRORS.tooLarge
  return null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** Parses the wire body; anything out of shape fails closed (`null`). */
export function parseDocumentAsset(data: unknown): ReleaseDocumentAsset | null {
  const record = asRecord(data)
  if (record === null) return null
  const { mediaId, fileName, sizeBytes, url } = record
  if (typeof mediaId !== 'string' || mediaId === '') return null
  if (typeof fileName !== 'string' || typeof sizeBytes !== 'number' || sizeBytes < 0) return null
  return { mediaId, fileName, sizeBytes, url: typeof url === 'string' ? url : '' }
}

function statusOf(error: unknown): number | undefined {
  const response = (error as { response?: { status?: unknown } } | null)?.response
  return typeof response?.status === 'number' ? response.status : undefined
}

function messageForStatus(status: number | undefined): string {
  switch (status) {
    case 401: case 403: return DOCUMENT_ERRORS.refused
    case 413: return DOCUMENT_ERRORS.tooLarge
    case 415: return DOCUMENT_ERRORS.unsupported
    case 422: return DOCUMENT_ERRORS.scanned
    case 429: return DOCUMENT_ERRORS.rateLimited
    default: return DOCUMENT_ERRORS.failed
  }
}

const mockRegistry = new Map<string, ReleaseDocumentAsset>()

export async function uploadReleaseDocument(file: File): Promise<ReleaseDocumentAsset> {
  const problem = checkPdf(file)
  if (problem !== null) throw new DocumentUploadError(problem)

  if (USE_MOCK_DATA) {
    const asset: ReleaseDocumentAsset = {
      mediaId: `mock-doc-${crypto.randomUUID()}`,
      fileName: file.name,
      sizeBytes: file.size,
      url: URL.createObjectURL(file),
    }
    mockRegistry.set(asset.mediaId, asset)
    return asset
  }

  const form = new FormData()
  form.append('file', file)
  try {
    const response = await api.post<unknown>('/media/documents', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    const asset = parseDocumentAsset(response.data)
    if (asset === null) throw new DocumentUploadError(DOCUMENT_ERRORS.failed)
    return asset
  } catch (error) {
    if (error instanceof DocumentUploadError) throw error
    throw new DocumentUploadError(messageForStatus(statusOf(error)))
  }
}

/** The document's name, size and download link; `null` when it cannot be read (not found). */
export async function fetchReleaseDocument(mediaId: string): Promise<ReleaseDocumentAsset | null> {
  if (USE_MOCK_DATA) return mockRegistry.get(mediaId) ?? null
  try {
    const response = await api.get<unknown>(`/media/documents/${encodeURIComponent(mediaId)}`)
    return parseDocumentAsset(response.data)
  } catch {
    return null
  }
}

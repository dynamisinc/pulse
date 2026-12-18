/**
 * features/press/data/pressApi.ts
 * ---------------------------------------------------------------------------
 * The press AUTHOR API client (press-room story 07, #743; PC-3 routes). Plain
 * async functions over the shared axios client (`core/services/api`), every
 * call through `withPressMock` so the ONE mock/live flip point is the press
 * mock's (`USE_MOCK_PRESS`). Every body that is read passes its contract guard
 * (`../contract`): an out-of-shape answer is a `PressContractError`, never a
 * blind cast.
 *
 *   GET    /press/orgs                 the orgs this human may release as
 *   GET    /press/releases/{id}        one release (author / org-mate view)
 *   POST   /press/releases             create a draft            (version 0)
 *   PUT    /press/releases/{id}        autosave; a stale version is a 409
 *   DELETE /press/releases/{id}        soft-delete an own draft
 *   POST   /press/documents            the download-only PDF attachment
 *
 * The client NEVER sends an exercise id, an origin or an acting human: the
 * server takes those from the session (COR-001, COR-018). Hooks live beside
 * this file (`useReleaseOrgs`, `useRelease`, `useSaveRelease`, ...).
 *
 * World: participant (data only). No React, no MUI.
 */

import { api } from '@/core/services/api'
import {
  isReleaseAuthorDto,
  isReleaseOrgList,
  type ReleaseAuthorDto,
  type ReleaseDocumentDto,
  type ReleaseOrgDto,
} from '../contract'
import { getAccessToken } from '@/core/auth/tokenStore'
import { USE_MOCK_PRESS, withPressMock } from '../mocks'
import type { ReleaseWriteBody } from './pressWriteBody'
import {
  PressApiError,
  PressContractError,
  ReleaseConflictError,
  retryAfterMsOf,
  statusOf,
  toDocumentError,
} from './pressErrors'

type Candidate = Record<string, unknown>

function asRecord(value: unknown): Candidate | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Candidate) : null
}

/**
 * Guards one author DTO. A fresh draft may have a BLANK headline (the headline is
 * only required at publish, D4-001) while the contract guard requires a non-empty
 * one, so the guard sees a stand-in for a blank headline; the DTO that is
 * returned keeps the blank. (Open item for the orchestrator: align the guard.)
 */
// TODO(press story 04 contract merge, gate-1 S-001): relax `isReleaseAuthorDto` to allow a blank
// headline for `draft` / `returned`, then delete the stand-in below.
export function readReleaseAuthorDto(body: unknown): ReleaseAuthorDto {
  const record = asRecord(body)
  const blankHeadline = record !== null && record.headline === ''
  const candidate = blankHeadline ? { ...record, headline: '(untitled)' } : body
  if (!isReleaseAuthorDto(candidate)) throw new PressContractError('release')
  return blankHeadline ? { ...candidate, headline: '' } : candidate
}

function fail(error: unknown, fallback: string): never {
  if (error instanceof PressApiError) throw error
  throw new PressApiError(fallback, statusOf(error), retryAfterMsOf(error))
}

/**
 * `GET /press/orgs`. A 403 / 404 means "this human cannot release as any org" (the read-only
 * state).
 */
export async function fetchReleaseOrgs(signal?: AbortSignal): Promise<readonly ReleaseOrgDto[]> {
  try {
    const { data } = await api.get<unknown>('/press/orgs', withPressMock(signal ? { signal } : undefined))
    if (!isReleaseOrgList(data)) throw new PressContractError('organization list')
    return data
  } catch (error) {
    return fail(error, 'The organizations could not be loaded.')
  }
}

/** `GET /press/releases/{id}`. */
export async function fetchRelease(id: string, signal?: AbortSignal): Promise<ReleaseAuthorDto> {
  try {
    const { data } = await api.get<unknown>(
      `/press/releases/${encodeURIComponent(id)}`,
      withPressMock(signal ? { signal } : undefined),
    )
    return readReleaseAuthorDto(data)
  } catch (error) {
    return fail(error, 'The release could not be loaded.')
  }
}

/** `POST /press/releases`: creates the draft. */
export async function createRelease(body: ReleaseWriteBody): Promise<ReleaseAuthorDto> {
  try {
    const { data } = await api.post<unknown>('/press/releases', body, withPressMock())
    return readReleaseAuthorDto(data)
  } catch (error) {
    return fail(error, 'The draft could not be saved.')
  }
}

/**
 * The release a 409 carries. Story 04's 409 is ProblemDetails with the current release under the
 * `item` extension; a bare DTO body is read too (tolerant). null when neither parses.
 */
function conflictCopyOf(error: unknown): ReleaseAuthorDto | null {
  const body = (error as { response?: { data?: unknown } } | null)?.response?.data
  const record = asRecord(body)
  for (const candidate of [record?.item, body]) {
    try {
      return readReleaseAuthorDto(candidate)
    } catch {
      // try the next shape
    }
  }
  return null
}

/**
 * `PUT /press/releases/{id}`: autosave. 409 → `ReleaseConflictError` carrying the server's copy.
 */
export async function updateRelease(id: string, body: ReleaseWriteBody): Promise<ReleaseAuthorDto> {
  try {
    const { data } = await api.put<unknown>(
      `/press/releases/${encodeURIComponent(id)}`,
      body,
      withPressMock(),
    )
    return readReleaseAuthorDto(data)
  } catch (error) {
    if (statusOf(error) === 409) throw new ReleaseConflictError(conflictCopyOf(error))
    return fail(error, 'The draft could not be saved.')
  }
}

/** `DELETE /press/releases/{id}`: an own draft only (soft delete). */
export async function deleteRelease(id: string): Promise<void> {
  try {
    await api.delete(`/press/releases/${encodeURIComponent(id)}`, withPressMock())
  } catch (error) {
    fail(error, 'The draft could not be deleted.')
  }
}

function isReleaseDocument(value: unknown): value is ReleaseDocumentDto {
  const c = asRecord(value)
  return (
    c !== null &&
    typeof c.mediaId === 'string' && c.mediaId.length > 0 &&
    typeof c.fileName === 'string' && c.fileName.length > 0 &&
    typeof c.sizeBytes === 'number' && Number.isInteger(c.sizeBytes) && c.sizeBytes >= 0
  )
}

export interface UploadPressDocumentOptions {
  readonly signal?: AbortSignal
  /** A fraction in [0, 1]. */
  readonly onProgress?: (fraction: number) => void
}

/**
 * `POST /press/documents`: the download-only PDF attachment. Resolves with the
 * stamped `{ mediaId, fileName, sizeBytes }`; NOTHING publishes as a result. A
 * refusal rejects with a `PressDocumentError` whose message is readable (story
 * 02: cap 413, not a PDF 415, deny-list scan 422).
 */
export async function uploadPressDocument(
  file: File,
  options: UploadPressDocumentOptions = {},
): Promise<ReleaseDocumentDto> {
  const form = new FormData()
  form.append('file', file)
  try {
    const { data } = await api.post<unknown>(
      '/press/documents',
      form,
      withPressMock({
        headers: { 'Content-Type': 'multipart/form-data' },
        ...(options.signal ? { signal: options.signal } : {}),
        onUploadProgress: event => {
          if (event.progress !== undefined) options.onProgress?.(event.progress)
          else if (event.total) options.onProgress?.(event.loaded / event.total)
        },
      }),
    )
    if (!isReleaseDocument(data)) throw new PressContractError('document')
    return { mediaId: data.mediaId, fileName: data.fileName, sizeBytes: data.sizeBytes }
  } catch (error) {
    if (error instanceof PressApiError) throw error
    if ((error as { code?: unknown } | null)?.code === 'ERR_CANCELED') throw error
    throw toDocumentError(error)
  }
}

/**
 * The FINAL save as the page is going away (`pagehide`). An axios XHR is cancelled by an unload,
 * so this uses `fetch` with `keepalive`, with the same base URL and bearer token as the shared
 * client. Best effort by nature: no response is read, no refresh-on-401, and browsers cap a
 * keepalive body (about 64 KB); a failure here is swallowed and the unload warning is the net.
 * Never used in mock mode.
 */
export function saveOnPageHide(id: string | null, body: ReleaseWriteBody): void {
  if (USE_MOCK_PRESS || typeof fetch !== 'function') return
  const base = String(api.defaults.baseURL ?? '/api').replace(/\/$/, '')
  const path = id === null ? '/press/releases' : `/press/releases/${encodeURIComponent(id)}`
  const token = getAccessToken()
  try {
    void fetch(`${base}${path}`, {
      method: id === null ? 'POST' : 'PUT',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    }).catch(() => undefined)
  } catch {
    // a body over the keepalive cap throws synchronously in some browsers
  }
}

/**
 * features/controller/avatarLibrary/avatarLibraryService.ts
 * ---------------------------------------------------------------------------
 * The API seam of the bundled avatar library (persona-management story 05, #57; COR-024). STAFF
 * world, no React, no theme.
 *
 *   GET  /api/staff/avatar-library                           -> AvatarLibraryItem[]
 *   POST /api/staff/avatar-library/{personaType}/{slug}/copy -> 201 MediaAssetView
 *
 * `copyAvatarToExercise` copies a library image into the CURRENT exercise's media (the server
 * resolves the exercise from the staff session; the client never sends an exercise id, COR-001)
 * and answers with the new asset, exactly like an upload. The caller then uses `asset.id` as the
 * persona's `avatarMediaId`.
 *
 * Errors: a failed copy rejects with a `MediaUploadError` whose `message` is ready to show in
 * words: the upload copy for 413/415/429/503, plus 404 (the item is gone: a drop-in file was
 * removed) and 403 (planner or controller only; read-only is refused). A malformed list or
 * asset fails closed. Mock / live: `USE_MOCK_DATA` routes the same calls through
 * `avatarLibraryMock`.
 */

import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import {
  MediaUploadError,
  mediaUploadErrorMessage,
  type MediaAssetView,
} from '@/core/media'
import { parseMediaAssetView } from '@/core/media/mediaGuards'
import { isPersonaType } from '@/features/personas'
import { avatarLibraryMockAdapter } from './avatarLibraryMock'
import type { AvatarLibraryItem } from './types'

const BASE = '/staff/avatar-library'
const TIMEOUT_MS = 30_000

/** Staff copy for the failures the upload texts do not cover. */
export const AVATAR_LIBRARY_ERROR_TEXT = {
  listFailed: 'The avatar library could not be loaded.',
  notFound: 'That avatar is no longer in the library. Choose another one.',
  forbidden:
    'You are not allowed to add images to this exercise. Planners and controllers can.',
  malformed: 'The avatar library replied, but this console could not read the reply.',
} as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseItem(value: unknown): AvatarLibraryItem | undefined {
  if (!isRecord(value)) return undefined
  const { id, personaType, kind, label, url } = value
  if (typeof id !== 'string' || id === '' || !isPersonaType(personaType)) return undefined
  if (typeof kind !== 'string' || typeof label !== 'string' || label === '') return undefined
  if (typeof url !== 'string' || url === '') return undefined
  return { id, personaType, kind, label, url }
}

/** `GET` the library. Rejects on a failed request or a malformed body (never an empty list). */
export async function listAvatarLibrary(): Promise<AvatarLibraryItem[]> {
  const response = await api.get<unknown>(BASE, {
    timeout: TIMEOUT_MS,
    ...(USE_MOCK_DATA ? { adapter: avatarLibraryMockAdapter } : {}),
  })
  const data = response.data
  if (!Array.isArray(data)) throw new Error(AVATAR_LIBRARY_ERROR_TEXT.malformed)
  const rows = data.map(parseItem)
  if (!rows.every(row => row !== undefined)) throw new Error(AVATAR_LIBRARY_ERROR_TEXT.malformed)
  return rows
}

function statusOf(failure: unknown): number | undefined {
  if (typeof failure !== 'object' || failure === null) return undefined
  const response = (failure as { response?: { status?: unknown } }).response
  return typeof response?.status === 'number' ? response.status : undefined
}

function copyMessage(status: number | undefined): string {
  if (status === 404) return AVATAR_LIBRARY_ERROR_TEXT.notFound
  if (status === 403) return AVATAR_LIBRARY_ERROR_TEXT.forbidden
  return mediaUploadErrorMessage(status, 'image')
}

/**
 * Copies library item `id` (`{personaType}/{slug}`) into the current exercise's media.
 * Resolves with the new image asset; rejects with a `MediaUploadError` carrying words.
 */
export async function copyAvatarToExercise(id: string): Promise<MediaAssetView> {
  const [personaType, slug, ...extra] = id.split('/')
  if (!personaType || !slug || extra.length > 0) {
    throw new MediaUploadError(AVATAR_LIBRARY_ERROR_TEXT.notFound, 404)
  }
  let data: unknown
  try {
    const response = await api.post<unknown>(
      `${BASE}/${encodeURIComponent(personaType)}/${encodeURIComponent(slug)}/copy`,
      undefined,
      {
        timeout: TIMEOUT_MS,
        ...(USE_MOCK_DATA ? { adapter: avatarLibraryMockAdapter } : {}),
      },
    )
    data = response.data
  } catch (failure) {
    const status = statusOf(failure)
    throw new MediaUploadError(copyMessage(status), status)
  }
  const asset = parseMediaAssetView(data)
  if (asset === undefined) throw new MediaUploadError(AVATAR_LIBRARY_ERROR_TEXT.malformed)
  return asset
}

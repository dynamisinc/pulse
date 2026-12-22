/**
 * features/controller/avatarLibrary/avatarLibraryMock.ts
 * ---------------------------------------------------------------------------
 * MOCK-MODE ONLY (`USE_MOCK_DATA`): the avatar-library routes without a backend (persona-
 * management story 05, #57). It mirrors the server:
 *
 *   GET  /staff/avatar-library                         200 the list, ordered by type then label
 *   POST /staff/avatar-library/{type}/{slug}/copy      201 a `MediaAssetView` of a NEW exercise
 *                                                      media asset (the copy); 404 if unknown
 *
 * The catalogue is the GENERATED manifest (`avatarLibraryManifest.generated.ts`, written by
 * `npm run avatars:render` next to the SVG sources in `public/mock-media/avatar-library/`), so the
 * mock can never drift from the art. The SVGs are used ONLY as `<img>` sources, so no script runs.
 *
 * A copy registers a new `mock-media-<id>` asset in the mock media registry (like a mock upload),
 * so the persona create / edit mocks accept it as `avatarMediaId` and the media library lists it.
 * Copying the same item twice yields two assets, as the server does.
 */

import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios'
import { scenarioNow } from '@/core/clock'
import { generateEventId } from '@/core/telemetry'
import { registerMockMedia, type MediaAssetView } from '@/core/media'
import { isPersonaType } from '@/features/personas'
import { AVATAR_LIBRARY_MANIFEST } from './avatarLibraryManifest.generated'
import type { AvatarLibraryItem } from './types'

const BASE = '/mock-media/avatar-library'

/** The mock catalogue (already ordered by type, then label). */
export const MOCK_AVATAR_LIBRARY: readonly AvatarLibraryItem[] = AVATAR_LIBRARY_MANIFEST.flatMap(
  row =>
    isPersonaType(row.personaType)
      ? [{
        id: row.id,
        personaType: row.personaType,
        kind: row.kind,
        label: row.label,
        url: `${BASE}/${row.personaType}/${row.file}`,
      }]
      : [],
)

/** The mock item with this id, or `undefined`. */
export function mockAvatarLibraryItem(id: string): AvatarLibraryItem | undefined {
  return MOCK_AVATAR_LIBRARY.find(item => item.id === id)
}

function respond(config: InternalAxiosRequestConfig, status: number, data: unknown) {
  return { data, status, statusText: status === 201 ? 'Created' : 'OK', headers: {}, config }
}

function refuse(config: InternalAxiosRequestConfig, status: number): Promise<never> {
  return Promise.reject(
    new AxiosError(
      `Request failed with status code ${status}`,
      AxiosError.ERR_BAD_REQUEST,
      config,
      null,
      { data: '', status, statusText: 'Not Found', headers: {}, config },
    ),
  )
}

export const avatarLibraryMockAdapter: AxiosAdapter = config => {
  const method = (config.method ?? 'get').toLowerCase()
  const path = (config.url ?? '').split('?')[0] ?? ''
  const at = path.indexOf('/avatar-library')
  const rest = at < 0 ? '' : path.slice(at + '/avatar-library'.length)
  const segments = rest.split('/').filter(part => part !== '').map(decodeURIComponent)

  if (segments.length === 0 && method === 'get') {
    return Promise.resolve(respond(config, 200, MOCK_AVATAR_LIBRARY))
  }
  if (segments.length === 3 && segments[2] === 'copy' && method === 'post') {
    const item = mockAvatarLibraryItem(`${segments[0]}/${segments[1]}`)
    if (item === undefined) return refuse(config, 404)
    const view: MediaAssetView = {
      id: `mock-media-${generateEventId()}`,
      kind: 'image',
      url: item.url,
      width: 512,
      height: 512,
    }
    registerMockMedia({
      ...view,
      fileName: `${item.id.split('/')[1] ?? 'avatar'}.svg`,
      uploadedAtScenario: scenarioNow().toISOString(),
    })
    return Promise.resolve(respond(config, 201, view))
  }
  return refuse(config, 404)
}

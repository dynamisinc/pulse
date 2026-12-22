/**
 * features/portal/resources/services/resourcesApi.ts
 * ---------------------------------------------------------------------------
 * The Resources shelf reads (exercise-portal story 15, #779; PC-4):
 * `GET /portal/resources` and `GET /portal/resources/{id}` through the shared
 * axios client (mocked by story 02's `withPortalMock`). Neither URL, query nor
 * body carries an exercise id: the server scopes by session (XC-001).
 *
 * FAIL CLOSED:
 *  - a body that does not pass story 02's runtime guards is thrown, never cast;
 *  - a bare 404 (disabled channel, hidden / deleted / unknown / other-exercise
 *    id) is `not-found`; any other failure is an error;
 *  - a STAFF session gets staff rows (hidden ones included) from the same
 *    routes, so a row that says `visible` other than `true` is dropped here:
 *    this is a participant surface and shows only what participants see;
 *  - media that is not an image or a document is dropped.
 *
 * MEDIA URLS are whatever `IMediaUrlSigner` mints: ABSOLUTE (a blob SAS, or
 * `/dev-media` on the API host in dev), and exempt from FC-9.3's host-relative
 * rule. URL safety belongs to `ContentMedia` (`resolveSafeMediaUrl`), as on
 * every channel.
 *
 * World: participant. No UI.
 */

import { api } from '@/core/services/api'
import type { ContentMediaDto } from '@/features/channels/contract'
import { isBareNotFound } from '@/features/channels/data/contentApi'
import { isPortalResourceDto, isPortalResourceList, type PortalResourceDto } from '../../contract'
import { withPortalMock } from '../../mocks'

export type ResourceListRead =
  | { readonly status: 'found'; readonly resources: readonly PortalResourceDto[] }
  | { readonly status: 'not-found' }

export type ResourceRead =
  | { readonly status: 'found'; readonly resource: PortalResourceDto }
  | { readonly status: 'not-found' }

/** A resource id as it may appear in a URL (a GUID). Anything else is never requested. */
const RESOURCE_ID = /^[A-Za-z0-9-]{1,64}$/

function isParticipantVisible(resource: PortalResourceDto): boolean {
  return !('visible' in resource) || resource.visible === true
}

function safeMedia(media: ContentMediaDto | null): ContentMediaDto | null {
  if (media === null) return null
  return media.kind === 'image' || media.kind === 'document' ? media : null
}

/** Copies the PC-3 fields only, so nothing else (staff fields) travels further. */
function toParticipant(resource: PortalResourceDto): PortalResourceDto {
  const { id, title, summary, bodyHtml, media } = resource
  return { id, title, summary, bodyHtml, media: safeMedia(media) }
}

/** The visible resources, in shelf order. */
export async function fetchResources(signal?: AbortSignal): Promise<ResourceListRead> {
  try {
    const response = await api.get<unknown>('/portal/resources', withPortalMock({ signal }))
    const body = response.data
    if (!isPortalResourceList(body)) throw new Error('fetchResources: invalid resource list')
    return { status: 'found', resources: body.filter(isParticipantVisible).map(toParticipant) }
  } catch (error) {
    if (isBareNotFound(error)) return { status: 'not-found' }
    throw error
  }
}

/** One visible resource. */
export async function fetchResource(id: string, signal?: AbortSignal): Promise<ResourceRead> {
  if (!RESOURCE_ID.test(id)) return { status: 'not-found' }
  try {
    const response = await api.get<unknown>(`/portal/resources/${id}`, withPortalMock({ signal }))
    const body = response.data
    if (!isPortalResourceDto(body)) throw new Error('fetchResource: invalid resource')
    if (!isParticipantVisible(body)) return { status: 'not-found' }
    return { status: 'found', resource: toParticipant(body) }
  } catch (error) {
    if (isBareNotFound(error)) return { status: 'not-found' }
    throw error
  }
}

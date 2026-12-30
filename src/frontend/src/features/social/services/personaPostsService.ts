/**
 * features/social/services/personaPostsService.ts
 * ---------------------------------------------------------------------------
 * The PROFILE TIMELINE read (persona-management story 04, #56). Participant world: pure service,
 * no UI.
 *
 *   GET /api/personas/{personaId}/posts?before={iso}&beforeId={guid}&take={n<=50}
 *
 * returns one persona's non-deleted posts in the caller's exercise (top-level only, unless
 * `includeReplies=true`), NEWEST scenario time first (Id tiebreak),
 * keyset-paged on `(scenarioTime, id)`: `before` + `beforeId` are the scenario time and id of the
 * OLDEST post already held; the next page is strictly older, or the
 * same instant with a smaller id (no tie is ever skipped or repeated). Both are absent for the
 * first page. The body is the same participant post shape as the feed (XC-002: no staff fields),
 * so the same `isPostArray` guard, `assembleFeedView` and
 * `<PostCard>` apply. It replaces the profile's old client-side filter of the newest feed posts,
 * which silently lost anything older than the feed window (backdated history).
 *
 * EXERCISE SCOPE (COR-001): no client `exerciseId` goes on the wire; the session binds the
 * exercise server-side. The caller keys its cache by exercise so two exercises never share a page.
 * SCENARIO TIME (COR-053): `before` and every returned `scenarioTime` are scenario instants; this
 * module never reads the wall clock.
 *
 * MOCK (`USE_MOCK_DATA`): the adapter reads the module-singleton `postStore` (the same set the mock
 * feed serves, which includes backdated history added through the staff console's mock) and applies
 * the same order, keyset and take, so mock mode pages exactly like the server.
 */

import type { AxiosAdapter } from 'axios'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { api } from '@/core/services/api'
import type { Post } from '@/features/social'
import { isPostArray } from './feedService'
import { mockPage, type PostPageRequest } from './postPaging'
import { postStore } from './postStore'

/** The server's page ceiling. */
export const MAX_TIMELINE_TAKE = 50
/** How many posts one "Load older posts" press asks for. */
export const TIMELINE_PAGE_SIZE = 20
/** The React Query key every persona's timeline starts with. */
export const PERSONA_TIMELINE_KEY = ['social', 'persona-posts'] as const

export interface PersonaPostsQuery extends Partial<PostPageRequest> {
  /** The persona's replies too (the "Posts & replies" tab). Default: top-level posts only. */
  readonly includeReplies?: boolean
}

function personaIdOfUrl(url: string | undefined): string {
  const parts = (url ?? '').split('?')[0]?.split('/').filter(part => part !== '') ?? []
  const raw = parts[parts.length - 2] ?? ''
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

const mockAdapter: AxiosAdapter = config => {
  const params = config.params as PersonaPostsQuery | undefined
  const personaId = personaIdOfUrl(config.url)
  const data = mockPage(
    postStore.getPosts().filter(post =>
      post.authorPersonaId === personaId &&
      (params?.includeReplies === true || post.inReplyTo === undefined)),
    { ...params, take: Math.min(params?.take ?? TIMELINE_PAGE_SIZE, MAX_TIMELINE_TAKE) },
  )
  return Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config })
}

/**
 * One page of `personaId`'s timeline. Throws on a request failure or a malformed body (fail
 * closed; nothing is substituted, COR-001).
 */
export async function resolvePersonaPosts(
  personaId: string,
  query: PersonaPostsQuery = {},
): Promise<Post[]> {
  const params = {
    ...(query.before !== undefined ? { before: query.before } : {}),
    ...(query.beforeId !== undefined ? { beforeId: query.beforeId } : {}),
    ...(query.includeReplies === true ? { includeReplies: true } : {}),
    take: Math.min(query.take ?? TIMELINE_PAGE_SIZE, MAX_TIMELINE_TAKE),
  }
  const response = await api.get<Post[]>(`/personas/${encodeURIComponent(personaId)}/posts`, {
    params,
    ...(USE_MOCK_DATA ? { adapter: mockAdapter } : {}),
  })
  if (!isPostArray(response.data)) {
    throw new Error('resolvePersonaPosts: resolution returned a malformed post set')
  }
  return response.data
}

/**
 * features/controller/content/contentService.ts
 * ---------------------------------------------------------------------------
 * The SERVICE SEAM of the staff authoring surface (channels-foundation story 17; the server side
 * is story 07, `Features/Channels/Content/Staff/StaffContentEndpoints.cs`). STAFF world, no UI.
 *
 *   1. `ContentService` (in `types.ts`) is the one interface the hooks program against.
 *   2. `createLiveContentService()` is the axios implementation of the LIVE routes, through the
 *      shared client `@/core/services/api` (base URL `VITE_API_URL` or `/api`, so the paths below
 *      are relative to it: `GET /content-items` IS `GET /api/content-items`).
 *   3. `getContentService()` is the mock / live flip point. It delegates to the ONE flag,
 *      `USE_MOCK_DATA`, read at CALL time (like `getInjectService`), and returns the in-memory mock
 *      (`contentMock.ts`) or the live service. `readContentList()` (the list plus its raw
 *      length, for the Top Stories board) makes the same choice on the same flag; it is not on
 *      `ContentService`.
 *
 * ROUTES (staff only; every mutation also needs the `controller` role, enforced by the server):
 *
 *   GET    /content-items?channel&status&outlet(id)&kind&limit  -> ChannelContentStaffDto[] (array)
 *   GET    /content-items/{id}                                  -> ChannelContentStaffDto
 *   GET    /content-items/{id}/preview            -> ChannelContentDto | tombstone (participant)
 *   POST   /content-items                                       -> 201 ChannelContentStaffDto
 *   PUT    /content-items/{id}                    -> ChannelContentStaffDto (body has `version`)
 *   DELETE /content-items/{id}                      -> 204, or 200 { sideEffectWarnings }
 *   POST   /content-items/{id}/publish      body PublishOptions? -> { item, sideEffectWarnings }
 *   POST   /content-items/{id}/schedule     body { scenarioTime, options? }
 *   POST   /content-items/{id}/retract      body { clearAlerts: true }? also clears its alerts
 *   POST   /content-items/{id}/unschedule | restore
 *          (schedule / unschedule / retract / restore / revise: the item, plus `sideEffectWarnings`
 *          when there are some)
 *   POST   /content-items/{id}/revise       body { kind, note?, fields, touchUpdatedStamp? }
 *   POST   /content-items/{id}/feature      body { rank }  (published items only)
 *   GET    /outlets/staff                                       -> StaffOutletDto[]
 *
 * NO `exerciseId` in any request, query or body (COR-001), and no acting human or origin (COR-018):
 * both come from the staff session.
 *
 * ERRORS are ProblemDetails with a readable `detail` and an `errors` array; a 409 carries the item
 * as it is now in the `item` extension (`held: true` for a gated publish). They are translated into
 * `ContentApiError` so the UI reacts to a KIND (conflict, invalid ...), never to a status number.
 * A 2xx whose body is not the contract rejects (fail closed) rather than rendering garbage.
 */

import axios from 'axios'
import { api } from '@/core/services/api'
import { sideEffectWarningsOf } from './sideEffectWarnings'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import {
  isChannelContentReadDto,
  isChannelContentStaffDto,
  isOutletDto,
  type ChannelContentStaffDto,
  type ContentWriteRequest,
  type PublishOptions,
} from '@/features/channels/contract'
import { contentMock } from './contentMock'
import {
  ContentApiError,
  type ContentApiErrorKind,
  type ContentPreviewDto,
  type ContentPublishResponse,
  type ContentReviseBody,
  type ContentScheduleBody,
  type ContentService,
  type StaffOutletDto,
} from './types'

const ITEMS = '/content-items'

/**
 * The page size the list asks for: the server's maximum (its default is
 * 50, which silently truncated).
 */
export const CONTENT_LIST_LIMIT = 200
const itemPath = (id: string): string => `${ITEMS}/${encodeURIComponent(id)}`

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function messagesOf(body: unknown): string[] {
  if (!isRecord(body)) return []
  const errors = body.errors
  if (Array.isArray(errors)) {
    const texts = errors.filter((entry): entry is string => typeof entry === 'string' && entry !== '')
    if (texts.length > 0) return texts
  }
  return typeof body.detail === 'string' && body.detail !== '' ? [body.detail] : []
}

/** Translates a failed axios call into a typed `ContentApiError`; anything else propagates. */
export function translateContentError(error: unknown): unknown {
  if (error instanceof ContentApiError) return error
  if (!axios.isAxiosError(error) || !error.response) return error
  const { status, data } = error.response as { status: number; data: unknown }
  const messages = messagesOf(data)
  const rawCurrent = isRecord(data) ? data.item : undefined
  const current = isChannelContentStaffDto(rawCurrent) ? rawCurrent : null
  const held = isRecord(data) && data.held === true
  let kind: ContentApiErrorKind = 'other'
  if (status === 409) kind = held ? 'held' : 'conflict'
  else if (status === 400) kind = 'invalid'
  else if (status === 404) kind = 'notFound'
  else if (status === 401) kind = 'unauthorized'
  else if (status === 403) kind = 'forbidden'
  else if (status === 429) kind = 'rateLimited'
  return new ContentApiError(kind, status, messages, current)
}

async function call<T>(request: () => Promise<{ data: T }>): Promise<T> {
  try {
    return (await request()).data
  } catch (error) {
    throw translateContentError(error)
  }
}

function expectItem(data: unknown, route: string): ChannelContentStaffDto {
  if (!isChannelContentStaffDto(data)) throw new Error(`Unrecognised content item from ${route}`)
  return data
}

/** A list read plus the RAW response length (malformed rows are dropped from `items`). */
export interface ContentListRead {
  readonly items: ChannelContentStaffDto[]
  readonly rawCount: number
}

type ListFilters = Parameters<ContentService['list']>[0]

async function readLiveList(filters: ListFilters): Promise<ContentListRead> {
  const params: Record<string, string | number> = { limit: CONTENT_LIST_LIMIT }
  if (filters.channel) params.channel = filters.channel
  if (filters.status) params.status = filters.status
  if (filters.outletId) params.outlet = filters.outletId
  if (filters.kind) params.kind = filters.kind
  const data = await call(() => api.get<unknown>(ITEMS, { params }))
  if (!Array.isArray(data)) throw new Error(`Unrecognised content list from GET /api${ITEMS}`)
  // A malformed row is dropped rather than failing the whole list (the run sheet's rule).
  return { items: data.filter(isChannelContentStaffDto), rawCount: data.length }
}

/**
 * The list with its raw length, for a caller that must know whether the server's page was full
 * (`rawCount >= CONTENT_LIST_LIMIT`), which the filtered rows cannot say.
 */
export async function readContentList(filters: ListFilters): Promise<ContentListRead> {
  if (!USE_MOCK_DATA) return readLiveList(filters)
  const rows = await contentMock.list(filters)
  return { items: rows.filter(isChannelContentStaffDto), rawCount: rows.length }
}

/** The live implementation. Stateless; safe to create more than once. */
export function createLiveContentService(): ContentService {
  const post = async (
    id: string,
    action: string,
    body?: unknown,
  ): Promise<ChannelContentStaffDto> => {
    const route = `${itemPath(id)}/${action}`
    return expectItem(await call(() => api.post<unknown>(route, body)), `POST /api${route}`)
  }

  return {
    async list(filters) {
      return (await readLiveList(filters)).items
    },
    async get(id) {
      return expectItem(await call(() => api.get<unknown>(itemPath(id))), `GET /api${itemPath(id)}`)
    },
    async preview(id) {
      const data = await call(() => api.get<unknown>(`${itemPath(id)}/preview`))
      if (!isChannelContentReadDto(data)) throw new Error('Unrecognised content preview')
      return data satisfies ContentPreviewDto
    },
    async outlets() {
      const data = await call(() => api.get<unknown>('/outlets/staff'))
      if (!Array.isArray(data)) throw new Error('Unrecognised outlet list from GET /api/outlets/staff')
      return data.filter((row): row is StaffOutletDto => isOutletDto(row) && isRecord(row)
        && typeof row.enabled === 'boolean')
    },
    async addDefaultOutlets(channelId) {
      const data = await call(() => api.post<unknown>('/outlets/defaults', { channelId }))
      if (!isRecord(data) || !Array.isArray(data.created)) {
        throw new Error('Unrecognised response from POST /api/outlets/defaults')
      }
      return data.created.filter((row): row is StaffOutletDto => isOutletDto(row) && isRecord(row)
        && typeof row.enabled === 'boolean')
    },
    async create(body: ContentWriteRequest) {
      return expectItem(await call(() => api.post<unknown>(ITEMS, body)), `POST /api${ITEMS}`)
    },
    async update(id, body) {
      return expectItem(await call(() => api.put<unknown>(itemPath(id), body)), `PUT /api${itemPath(id)}`)
    },
    async remove(id) {
      // 204 with no body, or 200 `{ sideEffectWarnings }` when a follow-up step reported something.
      return sideEffectWarningsOf(await call(() => api.delete<unknown>(itemPath(id))))
    },
    async publish(id, options: PublishOptions | null): Promise<ContentPublishResponse> {
      const route = `${itemPath(id)}/publish`
      const data = await call(() => api.post<unknown>(route, options ?? undefined))
      if (!isRecord(data) || !isChannelContentStaffDto(data.item)) {
        throw new Error(`Unrecognised publish response from POST /api${route}`)
      }
      const warnings = Array.isArray(data.sideEffectWarnings)
        ? data.sideEffectWarnings.filter((w): w is string => typeof w === 'string')
        : []
      return { item: data.item, sideEffectWarnings: warnings }
    },
    schedule: (id, body: ContentScheduleBody) => post(id, 'schedule', body),
    unschedule: id => post(id, 'unschedule'),
    retract: (id, clearAlerts = false) =>
      post(id, 'retract', clearAlerts ? { clearAlerts } : undefined),
    restore: id => post(id, 'restore'),
    revise: (id, body: ContentReviseBody) => post(id, 'revise', body),
    feature: (id, rank) => post(id, 'feature', { rank }),
  }
}

let live: ContentService | undefined

/** The mock / live flip point: `USE_MOCK_DATA` (dev and test) serves the in-memory mock. */
export function getContentService(): ContentService {
  if (USE_MOCK_DATA) return contentMock
  live ??= createLiveContentService()
  return live
}

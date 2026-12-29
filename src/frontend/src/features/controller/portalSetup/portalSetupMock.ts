/**
 * features/controller/portalSetup/portalSetupMock.ts
 * ---------------------------------------------------------------------------
 * The mock transport behind `portalSetupService` (mock mode and tests only): an in-memory portal
 * config and Resources shelf that behaves like stories 03 and 04 where the console can tell the
 * difference (version check -> 409, title rules and the 25 limit -> 400 with a `detail`, reorder
 * must name the whole shelf). The starter-story seed (story 21) creates 14 the first time (4
 * published, 10 scheduled) and skips all 14 after that. It never sanitizes HTML: the server is the
 * only sanitizer (NFR-004) and this data never reaches a participant. STAFF world, data only.
 * The seed mock returns counts only: it creates no content items.
 *
 * The mock exercise has News, Social and Weather on and Press Room off, so the console's
 * "channel is off" row is visible on the dev server.
 */

import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import { getMockMediaAsset } from '@/core/media'
import type { ContentMediaDto } from '@/features/channels/contract'
import {
  PORTAL_LIMITS,
  PORTAL_MODULE_IDS,
  type PortalConfigStaffDto,
  type PortalConfigWriteRequest,
  type PortalResourceStaffDto,
  type PortalResourceWriteRequest,
} from '@/features/portal/contract'

interface State {
  config: PortalConfigStaffDto
  resources: PortalResourceStaffDto[]
  enabledChannels: string[]
  nextId: number
  fillerSeeded: boolean
}

function initialState(): State {
  return {
    config: {
      portalName: null,
      cityName: 'Atlanta',
      tagline: null,
      logo: null,
      logoMediaId: null,
      layoutKey: 'anchor',
      modules: ['topStories', 'socialStream', 'pressLatest', 'weather', 'trending']
        .map(id => ({ id: id as (typeof PORTAL_MODULE_IDS)[number], enabled: true })),
      skinOverrides: null,
      resolvedName: 'Atlanta Today',
      version: 1,
    },
    resources: [
      {
        id: 'mock-resource-1',
        title: 'Participant quick-start guide',
        summary: 'How to take part in the exercise.',
        bodyHtml: '<p>Read this before the exercise starts.</p>',
        media: null,
        sortOrder: 1,
        visible: true,
        version: 1,
      },
      {
        id: 'mock-resource-2',
        title: 'Ground rules',
        summary: null,
        bodyHtml: null,
        media: null,
        sortOrder: 2,
        visible: false,
        version: 1,
      },
    ],
    enabledChannels: ['social', 'portal', 'news', 'weather'],
    nextId: 3,
    fillerSeeded: false,
  }
}

let state = initialState()

export function resetPortalSetupMock(): void {
  state = initialState()
}

export function setPortalSetupMockChannels(ids: readonly string[]): void {
  state.enabledChannels = [...ids]
}

/** Another editor's save: changes the stored config and bumps its version. */
export function editPortalSetupMockConfig(change: Partial<PortalConfigStaffDto>): void {
  state.config = { ...state.config, ...change, version: state.config.version + 1 }
}

/** Another editor's edit of one resource. */
export function editPortalSetupMockResource(
  id: string,
  change: Partial<PortalResourceStaffDto>,
): void {
  state.resources = state.resources.map(row =>
    row.id === id ? { ...row, ...change, version: row.version + 1 } : row)
}

/** Fills the shelf to `count` resources. */
export function fillPortalSetupMockShelf(count: number): void {
  while (state.resources.length < count) {
    const n = state.nextId++
    state.resources.push({
      id: `mock-resource-${n}`,
      title: `Resource ${n}`,
      summary: null,
      bodyHtml: null,
      media: null,
      sortOrder: n,
      visible: true,
      version: 1,
    })
  }
}

type Answer = [number, unknown]

const problem = (status: number, detail: string): Answer => [status, { detail }]
const STALE = 'Changed by someone else. Refresh to see the latest version.'

function media(id: string | null): ContentMediaDto | null {
  if (id === null) return null
  const asset = getMockMediaAsset(id)
  if (!asset) return null
  return {
    id,
    kind: 'image',
    role: 'inline',
    url: asset.url,
    contentType: 'image/png',
    width: asset.width ?? null,
    height: asset.height ?? null,
    durationSec: null,
    alt: '',
    posterUrl: null,
    caption: null,
  }
}

function putConfig(body: PortalConfigWriteRequest): Answer {
  if (body.version !== state.config.version) return problem(409, STALE)
  const name = body.portalName ?? (body.cityName ? `${body.cityName} Today` : 'Local Today')
  if ([...(body.portalName ?? '')].length > PORTAL_LIMITS.mastheadNameMaxLength) {
    return problem(400, 'The masthead name is too long.')
  }
  state.config = {
    ...state.config,
    portalName: body.portalName,
    cityName: body.cityName,
    tagline: body.tagline,
    logoMediaId: body.logoMediaId,
    logo: media(body.logoMediaId),
    layoutKey: body.layoutKey,
    modules: body.modules,
    skinOverrides: body.skinOverrides,
    resolvedName: name,
    version: state.config.version + 1,
  }
  return [200, state.config]
}

function resourceErrors(body: PortalResourceWriteRequest): string[] {
  const errors: string[] = []
  const title = body.title.trim()
  if (title === '') errors.push('A title is required.')
  if ([...title].length > PORTAL_LIMITS.resourceTitleMaxLength) {
    errors.push(`The title is ${[...title].length} characters; the limit is 120.`)
  }
  if ([...(body.summary ?? '')].length > PORTAL_LIMITS.resourceSummaryMaxLength) {
    errors.push('The summary is too long; the limit is 300.')
  }
  return errors
}

function written(body: PortalResourceWriteRequest) {
  return {
    title: body.title.trim(),
    summary: body.summary,
    bodyHtml: body.bodyHtml,
    media: media(body.mediaAssetId),
    visible: body.visible,
  }
}

function sorted(): PortalResourceStaffDto[] {
  return [...state.resources].sort((a, b) => a.sortOrder - b.sortOrder)
}

function resources(method: string, id: string | undefined, body: unknown): Answer {
  if (id === undefined) {
    if (method === 'get') return [200, sorted()]
    if (method !== 'post') return [404, null]
    const write = body as PortalResourceWriteRequest
    const errors = resourceErrors(write)
    if (errors.length > 0) return problem(400, errors.join(' '))
    if (state.resources.length >= PORTAL_LIMITS.maxResources) {
      return problem(400, 'The portal already has 25 resources; adding 1 would exceed the limit of 25.')
    }
    const row: PortalResourceStaffDto = {
      ...written(write),
      id: `mock-resource-${state.nextId++}`,
      sortOrder: Math.max(0, ...state.resources.map(r => r.sortOrder)) + 1,
      version: 1,
    }
    state.resources.push(row)
    return [201, row]
  }
  if (id === 'reorder') {
    const { orderedIds } = body as { orderedIds: string[] }
    if (orderedIds.length !== state.resources.length
      || !state.resources.every(r => orderedIds.includes(r.id))) {
      return problem(400, 'orderedIds must name every resource of the shelf exactly once.')
    }
    state.resources = state.resources.map(row => {
      const sortOrder = orderedIds.indexOf(row.id) + 1
      return sortOrder === row.sortOrder ? row : { ...row, sortOrder, version: row.version + 1 }
    })
    return [200, sorted()]
  }
  const existing = state.resources.find(r => r.id === id)
  if (!existing) return [404, null]
  if (method === 'delete') {
    state.resources = state.resources.filter(r => r.id !== id)
    return [204, '']
  }
  const write = body as PortalResourceWriteRequest
  if (write.version !== existing.version) return problem(409, STALE)
  const errors = resourceErrors(write)
  if (errors.length > 0) return problem(400, errors.join(' '))
  const row = { ...existing, ...written(write), version: existing.version + 1 }
  state.resources = state.resources.map(r => (r.id === id ? row : r))
  return [200, row]
}

function seedFiller(): Answer {
  const first = !state.fillerSeeded
  state.fillerSeeded = true
  return [200, first
    ? { created: 14, skipped: 0, published: 4, scheduled: 10 }
    : { created: 0, skipped: 14, published: 0, scheduled: 0 }]
}

function route(config: InternalAxiosRequestConfig): Answer {
  const method = (config.method ?? 'get').toLowerCase()
  const body: unknown = typeof config.data === 'string' ? JSON.parse(config.data) : config.data
  // A dummy origin only to parse the path; nothing is fetched.
  const segments = new URL(config.url ?? '', 'http://mock.invalid').pathname.split('/').filter(Boolean)
  if (segments[0] === 'channel-nav-config') {
    const channels = ['social', 'portal', 'news', 'press', 'weather']
      .map(id => ({ id, enabled: state.enabledChannels.includes(id) }))
    return [200, { channels }]
  }
  if (segments[0] !== 'portal') return [404, null]
  if (segments[1] === 'filler') {
    return segments[2] === 'seed' && method === 'post' ? seedFiller() : [404, null]
  }
  if (segments[1] === 'config') {
    if (method === 'get') return [200, state.config]
    return method === 'put' ? putConfig(body as PortalConfigWriteRequest) : [404, null]
  }
  return segments[1] === 'resources' ? resources(method, segments[2], body) : [404, null]
}

/** Answers from the in-memory state; a non-2xx rejects like a real axios response. */
export const portalSetupMockAdapter: AxiosAdapter = config => {
  const [status, data] = route(config)
  const response: AxiosResponse = {
    data: structuredClone(data),
    status,
    statusText: String(status),
    headers: {},
    config,
  }
  if (status < 300) return Promise.resolve(response)
  return Promise.reject(Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    config,
    response,
  }))
}

/**
 * features/press/mocks/pressPublicMock.ts
 * ---------------------------------------------------------------------------
 * The press PUBLIC reads on the mock (press-room story 09). Press adds no public route: the wire
 * reads F06/F15 (`/outlets?channel=press`, `/outlets/{slug}`, `/channels/press/content...`)
 * through `useContentList` / `useContentItem`, and the channels mock holds no press releases.
 * Rather than edit that foundation file, a request interceptor on the shared axios client swaps
 * the adapter for PRESS reads only, and only when `USE_MOCK_PRESS` is on (dev / test). Anything
 * else is untouched; a live build never installs it.
 *
 * A miss is a BARE 404, the live API's one not-found. No exercise id is read or sent.
 *
 * World: participant (data only).
 */

import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios'
import { api } from '@/core/services/api'
import type { ChannelContentDto, ChannelContentSummaryDto } from '@/features/channels/contract'
import { USE_MOCK_PRESS } from './pressMock'
import { MOCK_PRESS_OUTLETS, MOCK_PUBLIC_RELEASES, MOCK_PUBLIC_TOMBSTONES } from './publicFixtures'

function summaryOf(item: ChannelContentDto): ChannelContentSummaryDto {
  return {
    id: item.id,
    channelId: item.channelId,
    kind: item.kind,
    outlet: item.outlet,
    slug: item.slug,
    permalink: item.permalink,
    state: item.state,
    headline: item.headline,
    dek: item.dek,
    kicker: item.kicker,
    category: item.category,
    hero: item.hero,
    publishedScenarioTime: item.publishedScenarioTime,
    updatedScenarioTime: item.updatedScenarioTime,
    featured: item.featured,
    payload: item.payload,
  }
}

/** The mock's page size when a read asks for none. */
export const MOCK_PRESS_PAGE_SIZE = 20

const registered: ChannelContentDto[] = []

/** Extra public releases for a test or harness; returns the remover. */
export function registerMockPublicReleases(items: readonly ChannelContentDto[]): () => void {
  registered.push(...items)
  return () => {
    for (const item of items) {
      const index = registered.indexOf(item)
      if (index >= 0) registered.splice(index, 1)
    }
  }
}

const allReleases = (): ChannelContentDto[] => [...MOCK_PUBLIC_RELEASES, ...registered]

function param(config: InternalAxiosRequestConfig, name: string): string | null {
  const value = (config.params as Record<string, unknown> | undefined)?.[name]
  return typeof value === 'string' || typeof value === 'number' ? String(value) : null
}

function segmentsOf(config: InternalAxiosRequestConfig): string[] {
  const url = new URL(config.url ?? '', 'http://mock.invalid')
  return url.pathname.split('/').filter(Boolean)
}

/** Whether this request is a press public read the mock answers. */
function isPressRead(config: InternalAxiosRequestConfig): boolean {
  if ((config.method ?? 'get').toLowerCase() !== 'get') return false
  const [root, second] = segmentsOf(config)
  if (root === 'channels') return second === 'press'
  if (root !== 'outlets') return false
  if (second === undefined) return param(config, 'channel') === 'press'
  return MOCK_PRESS_OUTLETS.some(o => o.slug === second)
}

function answer(config: InternalAxiosRequestConfig): [number, unknown] {
  const segments = segmentsOf(config)
  if (segments[0] === 'outlets') {
    return segments.length === 1
      ? [200, MOCK_PRESS_OUTLETS]
      : [200, MOCK_PRESS_OUTLETS.find(o => o.slug === segments[1])]
  }
  if (segments.length === 3) {
    const slug = param(config, 'outlet')
    const rows = allReleases()
      .filter(i => slug === null || slug === 'wire-room' || i.outlet.slug === slug)
      .sort((a, b) => Date.parse(b.publishedScenarioTime) - Date.parse(a.publishedScenarioTime))
      .map(summaryOf)
    // The cursor is opaque to the client; here it is the next row's offset.
    const start = Number(param(config, 'cursor') ?? 0)
    const end = start + Number(param(config, 'limit') ?? MOCK_PRESS_PAGE_SIZE)
    const nextCursor = end < rows.length ? String(end) : null
    return [200, { items: rows.slice(start, end), nextCursor }]
  }
  const permalink = `/press/${segments[3]}/${segments[4]}`
  const found = allReleases().find(i => i.permalink === permalink)
    ?? MOCK_PUBLIC_TOMBSTONES.find(i => i.permalink === permalink)
  return found && segments.length === 5 ? [200, found] : [404, null]
}

export const pressPublicMockAdapter: AxiosAdapter = config => {
  const [status, data] = answer(config)
  const response = {
    data: structuredClone(data),
    status,
    statusText: status === 200 ? 'OK' : 'Not Found',
    headers: {},
    config,
  }
  if (status === 200) return Promise.resolve(response)
  return Promise.reject(Object.assign(new Error('Request failed with status code 404'), {
    isAxiosError: true,
    config,
    response,
  }))
}

let installed: number | null = null

/** Installs the interceptor once. Returns an uninstaller (tests). */
export function installPressPublicMock(): () => void {
  if (USE_MOCK_PRESS && installed === null) {
    installed = api.interceptors.request.use(config =>
      isPressRead(config) ? { ...config, adapter: pressPublicMockAdapter } : config,
    )
  }
  return () => {
    if (installed !== null) api.interceptors.request.eject(installed)
    installed = null
  }
}

/**
 * features/press/mocks/pressPublicMock.ts
 * ---------------------------------------------------------------------------
 * The press PUBLIC reads on the mock (press-room story 09): the adapter that answers
 * `/outlets?channel=press` and `/channels/press/content...` from the press fixtures. Loaded only
 * on demand by `installPressPublicMock.ts`, so neither it nor its fixtures reach a live build.
 *
 * A miss is a BARE 404, the live API's one not-found. No exercise id is read or sent.
 *
 * World: participant (data only).
 */

import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios'
import type { ChannelContentDto, ChannelContentSummaryDto } from '@/features/channels/contract'
import { MOCK_PRESS_OUTLETS, MOCK_PUBLIC_RELEASES, MOCK_PUBLIC_TOMBSTONES } from './publicFixtures'
import { withRevision } from './revisedPublic'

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

const allReleases = (): ChannelContentDto[] =>
  [...MOCK_PUBLIC_RELEASES, ...registered].map(withRevision)

function param(config: InternalAxiosRequestConfig, name: string): string | null {
  const value = (config.params as Record<string, unknown> | undefined)?.[name]
  return typeof value === 'string' || typeof value === 'number' ? String(value) : null
}

function segmentsOf(config: InternalAxiosRequestConfig): string[] {
  const url = new URL(config.url ?? '', 'http://mock.invalid')
  return url.pathname.split('/').filter(Boolean)
}

function answer(config: InternalAxiosRequestConfig): [number, unknown] {
  const segments = segmentsOf(config)
  if (segments[0] === 'outlets') return [200, MOCK_PRESS_OUTLETS]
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

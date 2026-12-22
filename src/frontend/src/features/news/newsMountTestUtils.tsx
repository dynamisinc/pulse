/* eslint-disable react-refresh/only-export-components -- test-only fixtures beside the providers */
/**
 * features/news/newsMountTestUtils.tsx
 * ---------------------------------------------------------------------------
 * TEST-ONLY harness for the news mount (story 02). The REAL hooks, guards and containers run;
 * only the transport is faked: a spy on the shared axios client answers `GET /outlets`, the
 * content list and the permalink read from a small in-memory "world", so a 404, a held
 * (in-flight) read and a malformed body are all reachable. The exercise context is mocked by
 * each test file (`vi.mock('@/core/exerciseContext', ...)`). Never import from app code.
 */

import { StrictMode, type ReactNode } from 'react'
import { render } from '@testing-library/react'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { vi } from 'vitest'
import type { AxiosResponse } from 'axios'
import { api } from '@/core/services/api'
import { MOCK_OUTLETS, MOCK_PUBLISHED_ARTICLE } from '@/features/channels/mocks'
import type {
  ChannelContentDto,
  ChannelContentReadDto,
  ChannelContentSummaryDto,
  OutletDto,
} from '@/features/channels'
import {
  FakeConnection,
  axiosError,
  makeWrapper,
  manualFrames,
} from '@/features/channels/data/dataTestUtils'
import { NewsChannel, type NewsChannelProps } from './NewsChannel'

export const NEWSLINE: OutletDto = MOCK_OUTLETS[0] as OutletDto
/** A second REAL skin (Courier-Ledger) as a second news outlet. */
export const LEDGER: OutletDto = {
  ...NEWSLINE,
  id: 'o-ledger',
  slug: 'the-ledger',
  name: 'The Courier-Ledger',
  tagline: 'Since 1887.',
  categories: ['City'],
  skinKey: 'courier-ledger',
  homeRoute: '/news/the-ledger',
}

export function articleFor(outlet: OutletDto, slug: string, over: Partial<ChannelContentDto> = {}) {
  const dto: ChannelContentDto = {
    ...MOCK_PUBLISHED_ARTICLE,
    id: `id-${outlet.slug}-${slug}`,
    outlet: {
      id: outlet.id, channelId: 'news', slug: outlet.slug, name: outlet.name, skinKey: outlet.skinKey,
    },
    slug,
    permalink: `/news/${outlet.slug}/${slug}`,
    headline: `Headline of ${slug}`,
    ...over,
  }
  return dto
}

export function summaryOf(
  dto: ChannelContentDto,
  over: Partial<ChannelContentSummaryDto> = {},
): ChannelContentSummaryDto {
  const {
    id, channelId, kind, outlet, slug, permalink, state, headline, dek, kicker, category, hero,
    publishedScenarioTime, updatedScenarioTime, featured, payload,
  } = dto
  return {
    id, channelId, kind, outlet, slug, permalink, state, headline, dek, kicker, category, hero,
    publishedScenarioTime, updatedScenarioTime, featured, payload, ...over,
  }
}

/** What the fake server knows. `undefined` for a permalink or list is the one bare 404. */
export interface World {
  /** `'not-found'`: the outlets route's ProblemDetails 404 (channel unknown or disabled). */
  outlets: readonly OutletDto[] | 'not-found' | 'error'
  /** keyed `outlet/slug`; a promise holds the read in flight. */
  items: Record<string, ChannelContentReadDto | Promise<ChannelContentReadDto> | 'error'>
  /** keyed by outlet slug. */
  lists: Record<string, readonly ChannelContentSummaryDto[] | 'error'>
  /** When set, every read waits for it (holds the whole page in its loading state). */
  gate?: Promise<void>
  /** When set, only the OUTLETS read waits for it. */
  outletsGate?: Promise<void>
  /** When set, only the content LIST read waits for it. */
  listGate?: Promise<void>
  /** A second page per outlet: the first page's `nextCursor` is `'c1'`, then these rows. */
  olderRows?: Record<string, readonly ChannelContentSummaryDto[]>
  /** When set, only a permalink read waits for it. */
  itemGate?: Promise<void>
  /** When set, only the OLDER page read waits for it. */
  olderGate?: Promise<void>
}

export function world(over: Partial<World> = {}): World {
  return { outlets: [NEWSLINE], items: {}, lists: {}, ...over }
}

/** Installs the transport spy; returns the calls made (URL + params), for isolation asserts. */
export function installWorld(w: World) {
  const calls: { url: string; params: unknown }[] = []
  vi.spyOn(api, 'get').mockImplementation(async (url: string, config?: { params?: unknown }) => {
    calls.push({ url, params: config?.params })
    await w.gate
    const ok = (data: unknown) => ({ data }) as AxiosResponse
    if (url === '/outlets') {
      await w.outletsGate
      if (w.outlets === 'not-found') throw axiosError(404, { status: 404, title: 'Not Found' })
      if (w.outlets === 'error') throw axiosError(500)
      return ok(w.outlets)
    }
    const list = /^\/channels\/news\/content$/.exec(url)
    if (list !== null) {
      const params = config?.params as
        { outlet?: string; cursor?: string; category?: string } | undefined
      const slug = params?.outlet ?? ''
      // `?category=` is matched like the server: trimmed, case-insensitive.
      const wanted = params?.category?.trim().toLowerCase()
      const inCategory = (rows: readonly ChannelContentSummaryDto[]) => (wanted === undefined
        ? rows
        : rows.filter(row => (row.category ?? '').trim().toLowerCase() === wanted))
      const older = w.olderRows?.[slug]
      if (params?.cursor === 'c1' && older !== undefined) {
        await w.olderGate
        return ok({ items: inCategory(older), nextCursor: null })
      }
      await w.listGate
      const rows = w.lists[slug]
      if (rows === undefined) throw axiosError(404)
      if (rows === 'error') throw axiosError(500)
      return ok({ items: inCategory(rows), nextCursor: older === undefined ? null : 'c1' })
    }
    const item = /^\/channels\/news\/content\/([^/]+)\/([^/]+)$/.exec(url)
    if (item !== null) {
      await w.itemGate
      const key = `${decodeURIComponent(item[1] ?? '')}/${decodeURIComponent(item[2] ?? '')}`
      const found = w.items[key]
      if (found === undefined) throw axiosError(404)
      if (found === 'error') throw axiosError(500)
      return ok(await found)
    }
    throw new Error(`unexpected GET ${url}`)
  })
  return calls
}

/** A navigation button the tests click (a real in-app navigation, like a link). */
export function Go({ to, label }: { to: string; label: string }) {
  const navigate = useNavigate()
  return <button type="button" onClick={() => void navigate(to)}>{label}</button>
}

export function newStream() {
  const connection = new FakeConnection()
  const frames = manualFrames()
  const stream = { connection, scheduleFrame: frames.scheduleFrame }
  return { connection, frames, options: { stream } }
}

export interface RenderNewsOptions {
  options?: NewsChannelProps['options']
  /** Reuse a query client (a warm-cache arrival). */
  client?: QueryClient
  /** Extra shell content rendered OUTSIDE the channel element (nav stand-ins). */
  shell?: ReactNode
  /** Render under `<StrictMode>`, as the app does (double effects and renders). */
  strict?: boolean
}

/** A stand-in shell (exercise brand variable) around `NewsChannel` in a memory router. */
export function renderNews(
  path: string,
  { options, shell, client: shared, strict = false }: RenderNewsOptions = {},
) {
  const made = makeWrapper()
  const client = shared ?? made.client
  const Wrapper = shared === undefined
    ? made.Wrapper
    : ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={shared}>{children}</QueryClientProvider>
    )
  // Never open a real realtime connection from a test: default to an inert fake.
  const channelOptions = { ...newStream().options, ...options }
  const Strict = strict ? StrictMode : ({ children }: { children: ReactNode }) => <>{children}</>
  const view = render(
    <Strict>
      <Wrapper>
        <MemoryRouter initialEntries={[path]}>
          <div
            data-testid="shell"
            style={{ '--pulse-brand-primary': '#0b3d91' } as React.CSSProperties}
          >
            {shell}
            <NewsChannel options={channelOptions} />
          </div>
        </MemoryRouter>
      </Wrapper>
    </Strict>,
  )
  return { ...view, client }
}

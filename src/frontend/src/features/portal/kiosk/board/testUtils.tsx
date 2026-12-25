/**
 * TEST-ONLY server, hub and providers for the kiosk board's specs (story 19). Each spec
 * mocks the module seams (`vi.mock`) and reads its fakes from `world` here.
 */
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { AxiosError } from 'axios'
import type { AlertDto, ChannelContentSummaryDto, ContentMediaDto } from '@/features/channels'
import { summary } from '@/features/channels/data/dataTestUtils'
import { AlertBar } from '@/features/participant-shell/components/AlertBar/AlertBar'
import { ShellContextProvider, type ShellVariant } from '@/features/participant-shell/mountContract'
import { WEATHER_SUMMARY_FIXTURE, type WeatherSummaryDto } from '@/features/weather/contract'
import type { Post } from '@/features/social'
import { PORTAL_DEFAULT_MODULE_ORDER, PORTAL_MODULE_CHANNELS, type PortalDto } from '../../contract'
import { KioskPortalBoard } from './KioskPortalBoard'

export const NOW = '2026-12-02T15:00:00.000Z'

export const image: ContentMediaDto = {
  id: 'm1', kind: 'image', role: 'hero', url: '/media/a.jpg', posterUrl: null,
  contentType: 'image/jpeg', width: 800, height: 600, durationSec: null,
  alt: 'Flooded street', caption: null,
}

export function story(n: number, overrides: Partial<ChannelContentSummaryDto> = {}) {
  return summary({ id: `s${n}`, headline: `Story ${n}`, ...overrides })
}

export function release(n: number, headline = `Release ${n}`) {
  return summary({
    id: `r${n}`, channelId: 'press', kind: 'release', headline,
    outlet: { id: 'o-p', channelId: 'press', slug: 'wire', name: 'County EMA', skinKey: 'wire-room' },
  })
}

export function post(id: string, second: number, text: string, extra: Partial<Post> = {}): Post {
  return {
    id,
    authorPersonaId: 'persona-1',
    text,
    counts: { reply: 0, repost: 0, like: 0 },
    scenarioTime: new Date(Date.parse(NOW) - 120_000 + second * 1000).toISOString(),
    exerciseId: 'ex-board',
    actingHumanId: 'human-x',
    createdWallClock: '2026-07-01T00:00:00.000Z',
    origin: 'participant',
    ...extra,
  }
}

export const PERSONA = {
  id: 'persona-1',
  displayName: 'Fairhaven Water',
  handle: 'FairhavenWater',
  verified: true,
  avatarColor: '#123456',
  initials: 'FW',
}

export const alert = (id: string, message: string): AlertDto => ({
  id, severity: 'emergency', message, scenarioTime: NOW,
  href: null, sourceChannel: null, contentId: null, expiresScenarioTime: null,
})

export function portal(
  modules: readonly string[] = PORTAL_DEFAULT_MODULE_ORDER,
  extra: Partial<PortalDto> = {},
): PortalDto {
  return {
    masthead: { name: 'Fairhaven Today', tagline: null, logo: null },
    layoutKey: 'anchor',
    modules: PORTAL_DEFAULT_MODULE_ORDER.filter(id => modules.includes(id))
      .map(id => ({ id, channelId: PORTAL_MODULE_CHANNELS[id] }) as PortalDto['modules'][number]),
    skinOverrides: null,
    hasResources: true,
    ...extra,
  }
}

/** What the fake server answers. `'error'` is a 500. */
export const world = {
  news: [] as ChannelContentSummaryDto[] | 'error',
  press: [] as ChannelContentSummaryDto[] | 'error',
  weather: WEATHER_SUMMARY_FIXTURE as WeatherSummaryDto | 'error',
  alerts: [] as AlertDto[] | 'error',
  channels: ['portal', 'news', 'social', 'press', 'weather'],
  urls: [] as string[],
}

export function resetWorld() {
  world.news = [1, 2, 3, 4, 5].map(n => story(n, n === 1 ? { hero: image, kicker: 'BREAKING' } : {}))
  world.press = [release(1)]
  world.weather = WEATHER_SUMMARY_FIXTURE
  world.alerts = []
  world.channels = ['portal', 'news', 'social', 'press', 'weather']
  world.urls = []
}

const ok = (data: unknown) => Promise.resolve({ data: structuredClone(data), status: 200 })
const boom = () => Promise.reject(new AxiosError('boom', 'ERR_BAD_RESPONSE', undefined, {}, {
  status: 500, statusText: 'error', data: {}, headers: {}, config: {} as never,
}))

export function serve(url: string): Promise<unknown> {
  world.urls.push(url)
  if (url.startsWith('/channels/news/content')) {
    return world.news === 'error' ? boom() : ok({ items: world.news, nextCursor: null })
  }
  if (url.startsWith('/channels/press/content')) {
    return world.press === 'error' ? boom() : ok({ items: world.press, nextCursor: null })
  }
  if (url === '/weather/summary') return world.weather === 'error' ? boom() : ok(world.weather)
  if (url === '/alerts') return world.alerts === 'error' ? boom() : ok({ alerts: world.alerts })
  if (url === '/channel-nav-config') {
    return ok({
      channels: world.channels.map(id => ({ id, label: id, icon: id, enabled: true })),
      currentChannelId: 'portal',
      hideWhenSingleChannel: false,
    })
  }
  return boom()
}

export function renderBoard(dto: PortalDto = portal(), variant: ShellVariant = 'kiosk') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ShellContextProvider value={{ variant, scenarioNow: new Date(NOW) }}>
        <MemoryRouter initialEntries={['/portal?display=1']}>
          <AlertBar />
          <KioskPortalBoard portal={dto} />
        </MemoryRouter>
      </ShellContextProvider>
    </QueryClientProvider>,
  )
}

export const board = () => screen.getByTestId('kiosk-portal-board')

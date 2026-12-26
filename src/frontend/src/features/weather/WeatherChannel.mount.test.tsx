/**
 * Weather story 06: the channel mounted the way the app mounts it, through the REAL
 * `ChannelRouter` and the real enablement guard (F08/F12). Only the transport is faked: a spy on
 * the shared axios client answers `/channel-nav-config` and `/outlets`. One describe per
 * acceptance criterion.
 */
import { StrictMode, type ReactNode } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AxiosResponse } from 'axios'
import { api } from '@/core/services/api'
import { axiosError } from '@/features/channels/data/dataTestUtils'
import type { OutletDto } from '@/features/channels'
import { MOCK_OUTLETS } from '@/features/channels/mocks'
import { getRegisteredChannels } from '@/features/channels/routing'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { ChannelRouter } from '@/features/participant-shell/channelRouter'
import { WEATHER_SITE_FIXTURES_BY_ZONE, WEATHER_ZONE_FIXTURES } from './contract'
import { WEATHER_MOCK_PERMALINK_CONTENT } from './mocks'
import './index'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
  useOptionalExerciseContext: () => undefined,
}))

const WEATHER: OutletDto = MOCK_OUTLETS.find(o => o.channelId === 'weather') as OutletDto

interface World {
  weatherEnabled: boolean
  outlets: readonly OutletDto[] | 'not-found' | 'error'
}
let world: World
let outletCalls: number

function installWorld(): void {
  vi.spyOn(api, 'get').mockImplementation((async (url: string, config?: { params?: { zone?: string } }) => {
    const ok = (data: unknown) => ({ data, status: 200 }) as AxiosResponse
    if (url === '/channel-nav-config') {
      const ids = ['social', ...(world.weatherEnabled ? ['weather'] : [])]
      return ok({
        channels: ids.map(id => ({ id, label: id, icon: id, enabled: true })),
        currentChannelId: 'social',
        hideWhenSingleChannel: false,
      })
    }
    if (url === '/outlets') {
      outletCalls += 1
      if (world.outlets === 'not-found') throw axiosError(404, { status: 404, title: 'Not Found' })
      if (world.outlets === 'error') throw axiosError(500)
      return ok(world.outlets)
    }
    if (url === '/weather/site') {
      // Story 08: the site read (story 03 fixtures). An unknown zone is the server's BARE 404.
      const site = WEATHER_SITE_FIXTURES_BY_ZONE[config?.params?.zone ?? 'kestrel-county-north']
      if (site === undefined) throw axiosError(404)
      return ok(structuredClone(site))
    }
    if (url === '/weather/zones') return ok(structuredClone(WEATHER_ZONE_FIXTURES))
    const permalink = /^\/channels\/weather\/content\/([^/]+)\/([^/]+)$/.exec(url)
    if (permalink !== null) {
      // Story 09: the permalink read (the mock content the site fixtures link to).
      const found = WEATHER_MOCK_PERMALINK_CONTENT.find(
        item => item.permalink === `/weather/${permalink[1]}/${permalink[2]}`,
      )
      if (found === undefined) throw axiosError(404)
      return ok(structuredClone(found))
    }
    throw new Error(`unexpected GET ${url}`)
  }) as unknown as typeof api.get)
}

beforeEach(() => {
  world = { weatherEnabled: true, outlets: [WEATHER] }
  outletCalls = 0
  installWorld()
})
afterEach(() => vi.restoreAllMocks())

function Go({ to }: { readonly to: string }) {
  const navigate = useNavigate()
  return <button type="button" onClick={() => void navigate(to)}>{`go ${to}`}</button>
}

function renderAt(path: string, extra?: ReactNode, strict = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <div data-testid="shell" style={{ '--pulse-brand-primary': '#0b3d91' } as React.CSSProperties}>
          {extra}
          <LocationProbe />
          <ChannelRouter />
        </div>
      </MemoryRouter>
    </QueryClientProvider>
  )
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree)
}

const scopeOf = (node: Element) => node.closest('[data-skin-scope]')

/** Records whether the masthead is EVER inserted into the document, in any commit. */
function watchMasthead() {
  let found = false
  const check = () => {
    if (document.querySelector('[data-testid="weather-masthead"]') !== null) found = true
  }
  const observer = new MutationObserver(check)
  observer.observe(document.body, { childList: true, subtree: true })
  return {
    ever: () => {
      check()
      return found
    },
    stop: () => observer.disconnect(),
  }
}

function LocationProbe() {
  const { pathname } = useLocation()
  return <output data-testid="location">{pathname}</output>
}

describe('AC Registration', () => {
  it('registers weather ONCE at /weather with a pass-through theme scope', () => {
    const weather = getRegisteredChannels().filter(channel => channel.id === 'weather')
    expect(weather).toHaveLength(1)
    expect(weather[0]?.pathPrefix).toBe('/weather')
    const Scope = weather[0]?.themeScope
    if (Scope === undefined) throw new Error('no theme scope')
    const { container } = render(<Scope><i data-testid="child" /></Scope>)
    expect(container.querySelector('[data-skin-scope]')).toBeNull()
    expect(screen.getByTestId('child')).toBeInTheDocument()
  })

  it.each([
    ['/weather', 'weather-home'],
    ['/weather/zones/kestrel-county-north', 'weather-home'],
    ['/weather/weather-desk/tornado-warning-2', 'weather-product-page'],
  ])('%s renders its page slot inside the Weather Desk skin scope', async (path, slot) => {
    renderAt(path)
    const node = await screen.findByTestId(slot)
    const scope = scopeOf(node)
    expect(scope).toHaveAttribute('data-skin-scope', `outlet-${WEATHER.slug}`)
    expect(scope).toHaveAttribute('data-skin-key', 'weather-desk')
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    // The guard stories 08/09 inherit: a REAL slot in its ready state is wrapped in
    // WeatherPageShell, so exactly one main, one masthead and one skin scope.
    expect(screen.getAllByRole('main')).toHaveLength(1)
    expect(screen.getAllByTestId('weather-masthead')).toHaveLength(1)
    expect(document.querySelectorAll('[data-skin-scope]')).toHaveLength(1)
    expect(screen.getByRole('main').closest('[data-skin-scope]')).toBe(scope)
  })

  it('passes the zone and permalink params to the slots', async () => {
    renderAt('/weather/zones/kestrel-county-north')
    expect(await screen.findByTestId('weather-home')).toHaveAttribute('data-zone', 'kestrel-county-north')
  })

  it('an unknown path inside the channel is the participant not-found, outside the skin scope', async () => {
    renderAt('/weather/a/b/c')
    const notFound = await screen.findByTestId('channel-not-found')
    expect(scopeOf(notFound)).toBeNull()
    expect(screen.queryByTestId('weather-masthead')).toBeNull()
    expect(document.title).toBe('Page not found')
    // No COBRA / default-MUI 404: the participant copy, one h1.
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument()
  })

  it('an unknown OUTLET slug on a permalink is the not-found, never the skinned frame (H-1)', async () => {
    const seen = watchMasthead()
    renderAt('/weather/not-an-outlet/some-product')
    const notFound = await screen.findByTestId('channel-not-found')
    expect(scopeOf(notFound)).toBeNull()
    expect(screen.queryByTestId('weather-channel-frame')).toBeNull()
    expect(seen.ever()).toBe(false)
    seen.stop()
  })

  it('a known outlet slug on a permalink renders the product slot', async () => {
    renderAt('/weather/' + WEATHER.slug + '/tornado-warning-2')
    expect(await screen.findByTestId('weather-product-page')).toBeInTheDocument()
  })

  it('the outlet slug is matched exactly, like news (a different case is unknown)', async () => {
    renderAt('/weather/' + WEATHER.slug.toUpperCase() + '/x')
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
  })

  it('the server homeRoute (/weather/<outlet slug>) redirects to /weather; an unknown slug is not-found', async () => {
    const first = renderAt('/weather/' + WEATHER.slug)
    expect(await screen.findByTestId('weather-home')).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/weather$/)
    first.unmount()
    renderAt('/weather/not-an-outlet')
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('weather-masthead')).toBeNull()
  })

  it('an unknown path needs no outlet read at all', async () => {
    renderAt('/weather/a/b/c')
    await screen.findByTestId('channel-not-found')
    expect(outletCalls).toBe(0)
  })

  it('a DISABLED channel is the same not-found (F08 guard), never the weather frame', async () => {
    world.weatherEnabled = false
    renderAt('/weather')
    const notFound = await screen.findByTestId('channel-not-found')
    expect(scopeOf(notFound)).toBeNull()
    expect(screen.queryByTestId('weather-channel-frame')).toBeNull()
    expect(outletCalls).toBe(0)
  })

  it('an outlets 404 (channel unknown to the server) is not-found too', async () => {
    world.outlets = 'not-found'
    renderAt('/weather')
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
  })

  it('an enabled channel with no outlet yet says so calmly; a deep link is still not-found', async () => {
    world.outlets = []
    const first = renderAt('/weather')
    expect(await screen.findByTestId('weather-empty')).toHaveTextContent(/no forecasts or alerts/i)
    expect(screen.queryByTestId('channel-not-found')).toBeNull()
    first.unmount()
    renderAt('/weather/some-desk/some-product')
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
  })

  it('an outlets failure shows a retry (outside the skin), and retrying recovers', async () => {
    world.outlets = 'error'
    renderAt('/weather')
    const alert = await screen.findByTestId('weather-error')
    expect(scopeOf(alert)).toBeNull()
    world.outlets = [WEATHER]
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByTestId('weather-home')).toBeInTheDocument()
  })
})

describe('AC Scope, not leak', () => {
  it('the skin wraps only the Weather Desk frame; the shell stays outside and keeps its brand', async () => {
    renderAt('/weather')
    const masthead = await screen.findByTestId('weather-masthead')
    expect(scopeOf(masthead)).not.toBeNull()
    const shell = screen.getByTestId('shell')
    expect(scopeOf(shell)).toBeNull()
    expect(shell.style.getPropertyValue('--pulse-brand-primary')).toBe('#0b3d91')
    expect(document.querySelectorAll('[data-skin-scope]')).toHaveLength(1)
  })

  it('publishes the severity hues as skin variables inside the scope', async () => {
    renderAt('/weather')
    const scope = scopeOf(await screen.findByTestId('weather-masthead')) as HTMLElement
    expect(scope.style.getPropertyValue('--pulse-skin-ext-weather-warning')).toBe('#8b0000')
    expect(scope.style.getPropertyValue('--pulse-skin-ext-weather-advisory')).toBe('#8a4b00')
  })
})

describe('AC Fictional identity', () => {
  it('shows the outlet name and tagline from useOutlets, never a real agency', async () => {
    renderAt('/weather')
    const masthead = await screen.findByTestId('weather-masthead')
    expect(masthead).toHaveTextContent(WEATHER.name)
    if (WEATHER.tagline) expect(masthead).toHaveTextContent(WEATHER.tagline)
    expect(masthead.textContent).not.toMatch(/National Weather|NOAA|\bNWS\b/i)
  })

  it('links the masthead name to the site home', async () => {
    renderAt('/weather/zones/kestrel-county-north')
    const link = (await screen.findByTestId('weather-wordmark')).closest('a')
    expect(link).toHaveAttribute('href', '/weather')
  })
})

describe('focus, title and landmarks', () => {
  it('moves focus to the new page h1 on an in-channel navigation; the first view is left alone', async () => {
    renderAt('/weather', <Go to="/weather/zones/kestrel-county-north" />)
    await screen.findByTestId('weather-home')
    expect(document.activeElement).not.toBe(screen.getByRole('heading', { level: 1 }))
    await userEvent.click(screen.getByRole('button', { name: 'go /weather/zones/kestrel-county-north' }))
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus())
  })

  it('sets the page title and has one main landmark, one h1, no second banner', async () => {
    renderAt('/weather')
    await screen.findByTestId('weather-home')
    expect(document.title).toBe('Northern Kestrel County')
    expect(screen.getAllByRole('main')).toHaveLength(1)
    expect(screen.queryAllByRole('banner')).toHaveLength(0)
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  })

  it('is axe clean (serious/critical) on the frame', async () => {
    const { container } = renderAt('/weather')
    await screen.findByTestId('weather-home')
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('survives StrictMode (double effects) with one scope and one h1', async () => {
    renderAt('/weather', undefined, true)
    await screen.findByTestId('weather-home')
    expect(document.querySelectorAll('[data-skin-scope]')).toHaveLength(1)
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  })
})

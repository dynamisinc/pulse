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
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AxiosResponse } from 'axios'
import { api } from '@/core/services/api'
import { axiosError } from '@/features/channels/data/dataTestUtils'
import type { OutletDto } from '@/features/channels'
import { MOCK_OUTLETS } from '@/features/channels/mocks'
import { getRegisteredChannels } from '@/features/channels/routing'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { ChannelRouter } from '@/features/participant-shell/channelRouter'
import './index'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

const WEATHER: OutletDto = MOCK_OUTLETS.find(o => o.channelId === 'weather') as OutletDto

interface World {
  weatherEnabled: boolean
  outlets: readonly OutletDto[] | 'not-found' | 'error'
}
let world: World
let outletCalls: number

function installWorld(): void {
  vi.spyOn(api, 'get').mockImplementation((async (url: string) => {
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
          <ChannelRouter />
        </div>
      </MemoryRouter>
    </QueryClientProvider>
  )
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree)
}

const scopeOf = (node: Element) => node.closest('[data-skin-scope]')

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
    ['/weather', 'weather-slot-site'],
    ['/weather/zones/north-county', 'weather-slot-site'],
    ['/weather/weather-desk/flash-flood-warning', 'weather-slot-product'],
  ])('%s renders its page slot inside the Weather Desk skin scope', async (path, slot) => {
    renderAt(path)
    const node = await screen.findByTestId(slot)
    const scope = scopeOf(node)
    expect(scope).toHaveAttribute('data-skin-scope', `outlet-${WEATHER.slug}`)
    expect(scope).toHaveAttribute('data-skin-key', 'weather-desk')
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  })

  it('passes the zone and permalink params to the slots', async () => {
    renderAt('/weather/zones/north-county')
    expect(await screen.findByTestId('weather-slot-site')).toHaveAttribute('data-zone', 'north-county')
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

  it('an unknown path needs no outlet read at all', async () => {
    renderAt('/weather/zones')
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

  it('an outlets 404 (channel unknown to the server) and an empty list are not-found too', async () => {
    world.outlets = 'not-found'
    const first = renderAt('/weather')
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
    first.unmount()
    world.outlets = []
    renderAt('/weather')
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
  })

  it('an outlets failure shows a retry (outside the skin), and retrying recovers', async () => {
    world.outlets = 'error'
    renderAt('/weather')
    const alert = await screen.findByTestId('weather-error')
    expect(scopeOf(alert)).toBeNull()
    world.outlets = [WEATHER]
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByTestId('weather-slot-site')).toBeInTheDocument()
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
    renderAt('/weather/zones/north-county')
    const link = (await screen.findByTestId('weather-wordmark')).closest('a')
    expect(link).toHaveAttribute('href', '/weather')
  })
})

describe('focus, title and landmarks', () => {
  it('moves focus to the new page h1 on an in-channel navigation; the first view is left alone', async () => {
    renderAt('/weather', <Go to="/weather/zones/north-county" />)
    await screen.findByTestId('weather-slot-site')
    expect(document.activeElement).not.toBe(screen.getByRole('heading', { level: 1 }))
    await userEvent.click(screen.getByRole('button', { name: 'go /weather/zones/north-county' }))
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus())
  })

  it('sets the page title and has one main landmark, one h1, no second banner', async () => {
    renderAt('/weather')
    await screen.findByTestId('weather-slot-site')
    expect(document.title).toBe('Weather')
    expect(screen.getAllByRole('main')).toHaveLength(1)
    expect(screen.queryAllByRole('banner')).toHaveLength(0)
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  })

  it('is axe clean (serious/critical) on the frame', async () => {
    const { container } = renderAt('/weather')
    await screen.findByTestId('weather-slot-site')
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('survives StrictMode (double effects) with one scope and one h1', async () => {
    renderAt('/weather', undefined, true)
    await screen.findByTestId('weather-slot-site')
    expect(document.querySelectorAll('[data-skin-scope]')).toHaveLength(1)
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  })
})

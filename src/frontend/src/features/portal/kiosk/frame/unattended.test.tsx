/**
 * Story 18 (#782) "Unattended": the keep-alive against the REAL axios client, token store and
 * session resolver (live mode), with a fake server at the adapter; the wake lock; the notice.
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HubConnectionState } from '@microsoft/signalr'
import { getAccessToken, takeReturnTo } from '@/core/auth'
import { clearTokens, setTokens } from '@/core/auth/tokenStore'
import { api, endRefreshCooldown } from '@/core/services/api'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { OverlayLayer } from '@/features/participant-shell/components/OverlayLayer/OverlayLayer'
import { useOverlayState } from '@/features/participant-shell/components/OverlayLayer/overlayState'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { KioskFrame } from './KioskFrame'
import { hiddenBySheet } from './sheetTestUtils'

const hub = vi.hoisted(() => ({ state: 'Connected' as string, start: vi.fn() }))

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/features/participant-shell/components/OverlayLayer/overlayState', async original => ({
  ...(await original<object>()),
  useOverlayState: vi.fn(),
}))
vi.mock('@/features/participant-shell/chromeConfig', async original => ({
  ...(await original<object>()),
  useChromeConfig: () => ({ enabled: true }),
}))
vi.mock('@/core/realtime/connection', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/realtime/connection')>()),
  realtimeConnection: {
    get state() { return hub.state },
    start: hub.start,
    // The connection notice inside the pause page listens for drops.
    lost: false,
    onStateChange: () => () => undefined,
  },
}))
vi.mock('@/core/exerciseContext', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/exerciseContext')>()),
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))
vi.mock('@/features/participant-shell/mountContract', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/participant-shell/mountContract')>()),
  useShellContext: () => ({ variant: 'kiosk', scenarioNow: new Date('2026-10-29T18:32:00Z') }),
}))

type Server = 'ok' | 'accessExpired' | 'refreshRefused' | 'offline' | 'forbidden' | 'hung'

let server: Server = 'ok'
let calls: string[] = []
let live = 'access-1'
let expiresAt = '2099-01-01T00:00:00Z'
const originalAdapter = api.defaults.adapter
let timeouts: number[] = []
let release: () => void = () => {}

const overlay = (state: 'none' | 'pause' | 'endex' | 'broadcast') =>
  vi.mocked(useOverlayState).mockReturnValue(
    { state, register: 'in-fiction', message: 'Real world.' } as ReturnType<typeof useOverlayState>,
  )

function respond(config: InternalAxiosRequestConfig, status: number, data: unknown) {
  const response = { data, status, statusText: '', headers: {}, config } as AxiosResponse
  if (status >= 400) {
    return Promise.reject(new AxiosError('fail', undefined, config, undefined, response))
  }
  return Promise.resolve(response)
}

const SESSION = {
  exerciseId: 'ex-1', personId: null, world: 'participant', scope: 'exercise', isLead: false,
  accountId: 'eph', actingHumanId: 'eph', role: 'participant', isReadOnly: true,
  expiresAt: '2099-01-01T00:00:00Z',
}

beforeEach(() => {
  vi.useFakeTimers()
  server = 'ok'
  timeouts = []
  release = () => {}
  overlay('none')
  expiresAt = '2099-01-01T00:00:00Z'
  hub.state = HubConnectionState.Connected
  hub.start.mockReset()
  hub.start.mockResolvedValue(undefined)
  calls = []
  live = 'access-1'
  clearTokens()
  setTokens({ token: 'access-1', refreshToken: 'refresh-1' }, { persist: true })
  endRefreshCooldown()
  setExerciseClock({ scenarioNow: () => new Date('2026-10-29T18:32:00Z') })
  api.defaults.adapter = config => {
    calls.push(config.url ?? '')
    if (server === 'hung') {
      // As axios's own adapters do: nothing, until the request's timeout (if any).
      timeouts.push(config.timeout ?? 0)
      return new Promise((resolve, reject) => {
        release = () => { void respond(config, 200, SESSION).then(resolve, reject) }
        if (config.timeout) {
          setTimeout(
            () => reject(new AxiosError('timeout', 'ECONNABORTED', config)), config.timeout,
          )
        }
      })
    }
    if (server === 'offline') {
      return Promise.reject(new AxiosError('Network Error', 'ERR_NETWORK', config))
    }
    if (config.url === '/auth/refresh') {
      if (server === 'refreshRefused') return respond(config, 401, null)
      live = 'access-2'
      server = 'ok'
      return respond(config, 200, { token: live, refreshToken: 'refresh-2' })
    }
    if (server === 'forbidden') return respond(config, 403, null)
    if (server !== 'ok') return respond(config, 401, null)
    return respond(config, 200, { ...SESSION, expiresAt })
  }
})

afterEach(() => {
  api.defaults.adapter = originalAdapter
  clearTokens()
  resetExerciseClock()
  vi.useRealTimers()
  Reflect.deleteProperty(navigator, 'wakeLock')
})

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const mount = (content = <p>Last content</p>, beside: ReactNode = null) => render(
  <MemoryRouter>
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <KioskFrame>{content}</KioskFrame>
      {beside}
    </QueryClientProvider>
  </MemoryRouter>,
)
const sessionCalls = () => calls.filter(url => url === '/session').length

describe('keep-alive', () => {
  it('refreshes an expired access token silently, keeping the content', async () => {
    mount()
    await advance(60_000)
    server = 'accessExpired'
    await advance(60_000)
    expect(calls).toContain('/auth/refresh')
    expect(getAccessToken()).toBe('access-2')
    expect(screen.getByText('Last content')).toBeInTheDocument()
    expect(screen.queryByTestId('kiosk-expired')).not.toBeInTheDocument()
  })

  it('a dropped connection keeps the content, shows nothing, backs off and recovers', async () => {
    mount()
    server = 'offline'
    await advance(60_000)
    expect(sessionCalls()).toBe(1)
    await advance(60_000)
    expect(sessionCalls()).toBe(2)
    await advance(60_000)
    expect(sessionCalls()).toBe(2)
    await advance(60_000)
    expect(sessionCalls()).toBe(3)
    expect(screen.getByText('Last content')).toBeInTheDocument()
    expect(screen.queryByTestId('kiosk-expired')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await advance(10 * 60_000)
    const before = sessionCalls()
    await advance(5 * 60_000)
    expect(sessionCalls() - before).toBe(1) // capped at five minutes
    server = 'ok'
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(0)
    })
    const after = sessionCalls()
    await advance(60_000)
    expect(sessionCalls()).toBe(after + 1)
  })

  it('a refused refresh shows the sign-in notice and stops asking', async () => {
    mount()
    server = 'refreshRefused'
    await advance(60_000)
    expect(screen.getByRole('heading', { name: 'This screen needs to be signed in again' }))
      .toHaveFocus()
    expect(screen.queryByText('Last content')).not.toBeInTheDocument()
    expect(screen.queryByTestId('kiosk-dateline')).not.toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/401|error|token|stack/i)
    const settled = calls.length
    await advance(60 * 60_000)
    window.dispatchEvent(new Event('online'))
    document.dispatchEvent(new Event('visibilitychange'))
    await advance(0)
    expect(calls).toHaveLength(settled)
    const link = screen.getByRole('link', { name: 'Sign in with the view-only code' })
    expect(link).toHaveAttribute('href', '/login')
    link.addEventListener('click', event => event.preventDefault())
    fireEvent.click(link)
    expect(takeReturnTo()).toBe('/portal?display=1')
  })

  it('hides the alert bar once over, so no stale alert stays on the screen', async () => {
    const bar = document.body.appendChild(document.createElement('div'))
    bar.dataset['testid'] = 'pulse-alert-bar'
    mount()
    await advance(0)
    expect(hiddenBySheet(bar)).toBe(false)
    server = 'refreshRefused'
    await advance(60_000)
    expect(screen.getByTestId('kiosk-expired')).toBeInTheDocument()
    expect(hiddenBySheet(bar)).toBe(true)
    bar.remove()
  })

  it('notices a refusal another request ran into', async () => {
    mount()
    act(() => clearTokens())
    await advance(5_000)
    expect(screen.getByTestId('kiosk-expired')).toBeInTheDocument()
    expect(calls).toEqual([])
  })

  it('one 403 then a 200 carries on', async () => {
    mount()
    server = 'forbidden'
    await advance(60_000)
    expect(screen.queryByTestId('kiosk-expired')).not.toBeInTheDocument()
    server = 'ok'
    await advance(60_000)
    server = 'forbidden'
    await advance(60_000)
    expect(screen.getByText('Last content')).toBeInTheDocument()
    expect(screen.queryByTestId('kiosk-expired')).not.toBeInTheDocument()
  })

  it('two 403s in a row end it, the second a full beat later', async () => {
    mount()
    server = 'forbidden'
    await advance(60_000)
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(59_000)
    })
    expect(sessionCalls()).toBe(1)
    expect(screen.queryByTestId('kiosk-expired')).not.toBeInTheDocument()
    await advance(1_000)
    expect(screen.getByTestId('kiosk-expired')).toBeInTheDocument()
    await advance(60 * 60_000)
    expect(sessionCalls()).toBe(2)
  })

  it('a hung beat is abandoned after 20 s as a dropped connection', async () => {
    mount()
    server = 'hung'
    await advance(60_000)
    expect(timeouts).toEqual([20_000])
    await advance(20_000)
    expect(screen.getByText('Last content')).toBeInTheDocument()
    expect(screen.queryByTestId('kiosk-expired')).not.toBeInTheDocument()
    server = 'ok'
    await advance(60_000)
    expect(sessionCalls()).toBe(2)
  })

  it('a wake-up during a beat runs another once it settles', async () => {
    mount()
    server = 'hung'
    await advance(60_000)
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(1_000)
    })
    expect(sessionCalls()).toBe(1)
    server = 'ok'
    await act(async () => {
      release()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(sessionCalls()).toBe(2)
    await advance(59_000)
    expect(sessionCalls()).toBe(2)
  })

  it.each(['pause', 'endex'] as const)('once over, a %s overlay left up is gone', async state => {
    overlay(state)
    mount(undefined, <OverlayLayer />)
    await advance(0)
    const layer = document.querySelector('[data-shell-layer="overlay"]') as Element
    expect(layer).toHaveFocus()
    expect(hiddenBySheet(layer)).toBe(false)
    server = 'refreshRefused'
    await advance(60_000)
    expect(hiddenBySheet(layer)).toBe(true)
    const shield = screen.queryByTestId('pulse-overlay-pause-alert-shield')
    expect(shield === null || hiddenBySheet(shield)).toBe(true)
    expect(screen.getByRole('heading', { name: 'This screen needs to be signed in again' }))
      .toHaveFocus()
  })

  it('once over, a break-fiction (real-world) message stays on screen', async () => {
    // "Over" can come while the hub is still open (two infrastructure 403s), so the message may
    // be live: hiding it is unsafe; a stale one left up is a safe failure a reload clears.
    overlay('broadcast')
    mount(undefined, <OverlayLayer />)
    await advance(0)
    const layer = screen.getByTestId('pulse-overlay-break-fiction')
    expect(hiddenBySheet(layer)).toBe(false)
    server = 'refreshRefused'
    await advance(60_000)
    expect(screen.getByRole('heading', { name: 'This screen needs to be signed in again' }))
      .toBeInTheDocument()
    expect(hiddenBySheet(layer)).toBe(false)
  })
})

describe('an access token near or past its expiry (client clock ahead)', () => {
  const start = Date.parse('2026-10-29T18:32:00Z')
  const fromNow = (ms: number) => new Date(start + ms).toISOString()
  beforeEach(() => vi.setSystemTime(start))

  it('a 200 already expired by 1 s is not over: looks again soon, then refreshes', async () => {
    mount()
    expiresAt = fromNow(59_000) // one second short of the first beat
    await advance(60_000)
    expect(screen.getByText('Last content')).toBeInTheDocument()
    expect(screen.queryByTestId('kiosk-expired')).not.toBeInTheDocument()
    expect(sessionCalls()).toBe(1)
    await advance(5_000)
    expect(sessionCalls()).toBe(2)
    await advance(5_000)
    expect(sessionCalls()).toBe(3) // not counted as a failure: no backoff
    server = 'accessExpired' // the server's clock catches up
    expiresAt = fromNow(60 * 60_000)
    await advance(5_000)
    expect(getAccessToken()).toBe('access-2')
    expect(screen.getByText('Last content')).toBeInTheDocument()
    const settled = sessionCalls()
    await advance(59_000)
    expect(sessionCalls()).toBe(settled) // back to the normal beat
  })

  it('a persistent skew gets three quick rechecks, then the ordinary beat, never over', async () => {
    mount()
    expiresAt = fromNow(-60 * 60_000)
    await advance(60_000)
    for (const expected of [2, 3, 4]) {
      await advance(5_000)
      expect(sessionCalls()).toBe(expected)
    }
    for (const expected of [5, 6]) {
      await advance(59_000)
      expect(sessionCalls()).toBe(expected - 1)
      await advance(1_000)
      expect(sessionCalls()).toBe(expected)
    }
    expect(screen.getByText('Last content')).toBeInTheDocument()
    expect(screen.queryByTestId('kiosk-expired')).not.toBeInTheDocument()

    // A success starts the count again.
    expiresAt = fromNow(24 * 60 * 60_000)
    await advance(60_000)
    expect(sessionCalls()).toBe(7)
    expiresAt = fromNow(-60 * 60_000)
    await advance(60_000)
    await advance(5_000)
    expect(sessionCalls()).toBe(9)
  })

  it('a token with minutes left is an ordinary success', async () => {
    mount()
    expiresAt = fromNow(90_000)
    await advance(60_000)
    await advance(5_000)
    expect(sessionCalls()).toBe(1)
    expect(screen.queryByTestId('kiosk-expired')).not.toBeInTheDocument()
  })
})

describe('the shared realtime connection', () => {
  it('is started again by a good beat once it has stopped, and only then', async () => {
    mount()
    await advance(60_000)
    expect(hub.start).not.toHaveBeenCalled()
    hub.state = HubConnectionState.Reconnecting
    await advance(60_000)
    expect(hub.start).not.toHaveBeenCalled()
    hub.state = HubConnectionState.Disconnected
    // vi.fn handles a rejected promise it returns, so watch for the caller's own handler.
    const handled = vi.fn((onRejected: (error: Error) => void) => onRejected(new Error('down')))
    hub.start.mockReturnValue({ catch: handled })
    await advance(60_000)
    expect(hub.start).toHaveBeenCalledTimes(1)
    await advance(60_000)
    expect(hub.start).toHaveBeenCalledTimes(2)
    expect(handled).toHaveBeenCalledTimes(2)
  })

  it('is started when the network returns, but not by a failed beat or after sign-out', async () => {
    mount()
    hub.state = HubConnectionState.Disconnected
    server = 'offline'
    await advance(60_000)
    expect(hub.start).not.toHaveBeenCalled()
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(hub.start).toHaveBeenCalledTimes(1)
    act(() => clearTokens())
    await advance(5_000)
    window.dispatchEvent(new Event('online'))
    expect(hub.start).toHaveBeenCalledTimes(1)
  })
})

describe('break-fiction and the signed-out notice', () => {
  const notice = () =>
    screen.getByRole('heading', { name: 'This screen needs to be signed in again' })
  let redraw: () => void = () => {}
  function Layer() {
    const [, setTurn] = useState(0)
    redraw = () => setTurn(turn => turn + 1)
    return <OverlayLayer />
  }
  const show = async (state: 'none' | 'broadcast') => {
    overlay(state)
    await act(async () => {
      redraw()
      await vi.advanceTimersByTimeAsync(0)
    })
  }
  const message = () => screen.getByTestId('pulse-overlay-break-fiction')

  it('up before the end: keeps the focus, then hands it to the notice', async () => {
    overlay('broadcast')
    mount(undefined, <Layer />)
    await advance(0)
    server = 'refreshRefused'
    await advance(60_000)
    expect(notice()).toBeInTheDocument()
    expect(message()).toHaveFocus()
    await show('none')
    expect(notice()).toHaveFocus()
  })

  it('arriving after the end over an open hub: shown, focused, then back', async () => {
    mount(undefined, <Layer />)
    server = 'forbidden'
    await advance(60_000)
    await advance(60_000)
    expect(notice()).toHaveFocus()
    expect(hub.state).toBe(HubConnectionState.Connected)
    await show('broadcast')
    expect(hiddenBySheet(message())).toBe(false)
    expect(message()).toHaveFocus()
    await show('none')
    expect(notice()).toHaveFocus()
  })

  it('after a later message the notice gets focus back from the body, not from its link', async () => {
    mount(undefined, <Layer />)
    server = 'forbidden'
    await advance(60_000)
    await advance(60_000)
    act(() => notice().blur()) // a click on the screen's background
    expect(document.body).toHaveFocus()
    await show('broadcast')
    await show('none')
    expect(notice()).toHaveFocus()
    const link = screen.getByRole('link', { name: 'Sign in with the view-only code' })
    act(() => link.focus())
    await show('broadcast')
    await show('none')
    expect(link).toHaveFocus()
  })
})

describe('the slow re-read', () => {
  function Module({ read, name = 'module' }: {
    readonly read: () => Promise<string>
    readonly name?: string
  }) {
    const [key] = useState(name)
    const { data } = useQuery({ queryKey: [key], queryFn: read })
    return <p>{data ?? 'nothing yet'}</p>
  }

  it('recovers a failed first read and picks up a change, every 5 minutes, until over', async () => {
    const read = vi.fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce('first')
      .mockResolvedValue('changed by the operator')
    // A shell query (the bar, the nav config) stays mounted after the content has gone.
    const shellRead = vi.fn<() => Promise<string>>().mockResolvedValue('shell')
    mount(<Module read={read} />, <Module name="shell" read={shellRead} />)
    await advance(4 * 60_000)
    expect(read).toHaveBeenCalledTimes(1)
    await advance(60_100)
    expect(screen.getByText('first')).toBeInTheDocument()
    await advance(5 * 60_000)
    expect(screen.getByText('changed by the operator')).toBeInTheDocument()
    act(() => clearTokens())
    await advance(5_000)
    const shellReads = shellRead.mock.calls.length
    await advance(60 * 60_000)
    expect(read).toHaveBeenCalledTimes(3)
    expect(shellRead).toHaveBeenCalledTimes(shellReads)
  })
})

describe('wake lock', () => {
  function fakeWakeLock() {
    const held: { released: boolean, release: () => Promise<void> }[] = []
    const request = vi.fn(() => {
      const sentinel = {
        released: false,
        release: vi.fn(() => {
          sentinel.released = true
          return Promise.resolve()
        }),
      }
      held.push(sentinel)
      return Promise.resolve(sentinel)
    })
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } })
    return { held, request }
  }

  it('is taken, taken again when the page returns, and released on unmount', async () => {
    const { held, request } = fakeWakeLock()
    const view = mount()
    await advance(0)
    expect(request).toHaveBeenCalledWith('screen')
    document.dispatchEvent(new Event('visibilitychange'))
    await advance(0)
    expect(request).toHaveBeenCalledTimes(1) // still held
    const first = held[0]
    if (first) first.released = true // the browser drops it when the page is hidden
    document.dispatchEvent(new Event('visibilitychange'))
    await advance(0)
    expect(request).toHaveBeenCalledTimes(2)
    view.unmount()
    expect(held[1]?.released).toBe(true)
  })

  it('a refusal, or no support, is ignored', async () => {
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true, value: { request: () => Promise.reject(new Error('no')) },
    })
    mount().unmount()
    Reflect.deleteProperty(navigator, 'wakeLock')
    mount()
    await advance(0)
    expect(screen.getByText('Last content')).toBeInTheDocument()
  })
})

/**
 * Story 18 (#782) "Unattended": the keep-alive against the REAL axios client, token store and
 * session resolver (live mode), with a fake server at the adapter; the wake lock; the notice.
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAccessToken, takeReturnTo } from '@/core/auth'
import { clearTokens, setTokens } from '@/core/auth/tokenStore'
import { api, endRefreshCooldown } from '@/core/services/api'
import { MemoryRouter } from 'react-router-dom'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { KioskFrame } from './KioskFrame'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/exerciseContext', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/exerciseContext')>()),
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))
vi.mock('@/features/participant-shell/mountContract', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/participant-shell/mountContract')>()),
  useShellContext: () => ({ variant: 'kiosk', scenarioNow: new Date('2026-10-29T18:32:00Z') }),
}))

type Server = 'ok' | 'accessExpired' | 'refreshRefused' | 'offline' | 'forbidden'

let server: Server = 'ok'
let calls: string[] = []
let live = 'access-1'
const originalAdapter = api.defaults.adapter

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
  calls = []
  live = 'access-1'
  clearTokens()
  setTokens({ token: 'access-1', refreshToken: 'refresh-1' }, { persist: true })
  endRefreshCooldown()
  setExerciseClock({ scenarioNow: () => new Date('2026-10-29T18:32:00Z') })
  api.defaults.adapter = config => {
    calls.push(config.url ?? '')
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
    return respond(config, 200, SESSION)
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
const mount = () => render(
  <MemoryRouter><KioskFrame><p>Last content</p></KioskFrame></MemoryRouter>,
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

  it('notices a refusal another request ran into', async () => {
    mount()
    act(() => clearTokens())
    await advance(5_000)
    expect(screen.getByTestId('kiosk-expired')).toBeInTheDocument()
    expect(calls).toEqual([])
  })

  it('a 403 for the session is over too', async () => {
    mount()
    server = 'forbidden'
    await advance(60_000)
    expect(screen.getByTestId('kiosk-expired')).toBeInTheDocument()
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

/**
 * Weather story 06, Gate 1 H-1 / L-6 / L-8: the page-slot seam. A TEST slot replaces the real
 * placeholders (so this file stands in for stories 08 and 09) and returns `WeatherPageShell` in
 * each state. Mounted through the real `ChannelRouter`. Proves: a slot-signalled not-found is the
 * SAME DOM and title as the router's disabled-channel not-found; the masthead is never in the
 * document in any commit before or during it (StrictMode too); a throwing slot shows the channel
 * error state; slots are keyed by exercise id.
 */
import { StrictMode, useEffect, useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AxiosResponse } from 'axios'
import { api } from '@/core/services/api'
import type { OutletDto } from '@/features/channels'
import { MOCK_OUTLETS } from '@/features/channels/mocks'
import { ChannelRouter } from '@/features/participant-shell/channelRouter'
import { WeatherPageShell, type WeatherPageState } from './layout/WeatherPageShell'
import './index'

const control = vi.hoisted(() => ({
  mode: 'ready' as 'ready' | 'not-found' | 'pending-then-not-found' | 'throw',
  exercise: 'ex-1',
  mounts: 0,
}))

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: control.exercise, timeZone: 'America/New_York' }),
}))

vi.mock('./routes/pageSlots', () => ({
  WeatherSiteSlot: function TestSiteSlot() {
    const [late, setLate] = useState(false)
    useEffect(() => {
      control.mounts += 1
      const timer = setTimeout(() => setLate(true), 20)
      return () => clearTimeout(timer)
    }, [])
    if (control.mode === 'throw') throw new Error('slot exploded')
    let state: WeatherPageState = 'ready'
    if (control.mode === 'not-found') state = 'not-found'
    if (control.mode === 'pending-then-not-found') state = late ? 'not-found' : 'pending'
    return (
      <WeatherPageShell state={state} title="A zone">
        <h1 data-testid="test-slot">A zone</h1>
      </WeatherPageShell>
    )
  },
  WeatherProductSlot: () => null,
}))

const WEATHER = MOCK_OUTLETS.find(o => o.channelId === 'weather') as OutletDto
let weatherEnabled: boolean

beforeEach(() => {
  control.mode = 'ready'
  control.exercise = 'ex-1'
  control.mounts = 0
  weatherEnabled = true
  vi.spyOn(api, 'get').mockImplementation((async (url: string) => {
    const ok = (data: unknown) => ({ data, status: 200 }) as AxiosResponse
    if (url === '/channel-nav-config') {
      const ids = ['social', ...(weatherEnabled ? ['weather'] : [])]
      return ok({
        channels: ids.map(id => ({ id, label: id, icon: id, enabled: true })),
        currentChannelId: 'social',
        hideWhenSingleChannel: false,
      })
    }
    if (url === '/outlets') return ok([WEATHER])
    throw new Error(`unexpected GET ${url}`)
  }) as unknown as typeof api.get)
})
afterEach(() => vi.restoreAllMocks())

function tree() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/weather/zones/north']}>
        <ChannelRouter />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

/** Every commit in which a masthead is present, via a DOM observer plus a final check. */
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

const normalize = (html: string) => html.replace(' tabindex="-1"', '')
const notFoundHtml = () =>
  normalize((screen.getByTestId('channel-not-found') as HTMLElement).outerHTML)

async function disabledChannelReference(): Promise<string> {
  weatherEnabled = false
  const view = render(tree())
  await screen.findByTestId('channel-not-found')
  const html = notFoundHtml()
  view.unmount()
  weatherEnabled = true
  return html
}

describe('slot-signalled not-found (stories 08 / 09 seam)', () => {
  it.each([[false], [true]])('is identical to the disabled-channel not-found, no masthead ever (strict=%s)',
    async strict => {
      const reference = await disabledChannelReference()
      control.mode = 'not-found'
      const seen = watchMasthead()
      render(strict ? <StrictMode>{tree()}</StrictMode> : tree())
      await screen.findByTestId('channel-not-found')
      expect(notFoundHtml()).toBe(reference)
      expect(document.title).toBe('Page not found')
      expect(document.querySelector('[data-skin-scope]')).toBeNull()
      expect(seen.ever()).toBe(false)
      seen.stop()
    })

  it('pending then not-found: bare placeholder, then not-found, never a masthead', async () => {
    control.mode = 'pending-then-not-found'
    const seen = watchMasthead()
    render(<StrictMode>{tree()}</StrictMode>)
    await screen.findByTestId('channel-not-found')
    expect(screen.queryByTestId('test-slot')).toBeNull()
    expect(document.title).toBe('Page not found')
    expect(seen.ever()).toBe(false)
    seen.stop()
  })

  it('a ready slot is skinned with the masthead and sets its own title', async () => {
    render(tree())
    expect(await screen.findByTestId('test-slot')).toBeInTheDocument()
    expect(screen.getByTestId('weather-masthead')).toBeInTheDocument()
    expect(document.title).toBe('A zone')
  })
})

describe('route error boundary (L-8)', () => {
  it('a throwing slot shows the channel error state with a retry, outside the skin', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    control.mode = 'throw'
    render(tree())
    const alert = await screen.findByTestId('weather-error')
    expect(alert.closest('[data-skin-scope]')).toBeNull()
    expect(screen.queryByTestId('weather-masthead')).toBeNull()
    control.mode = 'ready'
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByTestId('test-slot')).toBeInTheDocument()
  })
})

describe('slots are keyed by exercise id (L-6)', () => {
  it('an exercise switch remounts the slot', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    // A NEW element tree each time, so the rerender actually re-renders the router.
    const view = () => (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/weather/zones/north']}>
          <ChannelRouter />
        </MemoryRouter>
      </QueryClientProvider>
    )
    const { rerender } = render(view())
    await screen.findByTestId('test-slot')
    const before = control.mounts
    control.exercise = 'ex-2'
    rerender(view())
    await screen.findByTestId('test-slot')
    expect(control.mounts).toBeGreaterThan(before)
  })
})

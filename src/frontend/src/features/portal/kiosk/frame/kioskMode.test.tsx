/**
 * Story 18 (#782): the display itself, through the REAL router, shell, portal channel, skin,
 * layout and telemetry (the mount suite's composition). The session is supplied; only the nav
 * config, the portal read and the alerts are answered by the test.
 */
import { useEffect } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@/core/auth'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { api } from '@/core/services/api'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { getRegisteredChannels, registerChannel } from '@/features/channels/routing'
import { BrandThemeProvider } from '@/features/participant-shell/BrandThemeProvider'
import { ChannelRouter } from '@/features/participant-shell/channelRouter'
import { isWatermarkRequired } from '@/features/participant-shell/chromeConfig'
import type { Alert } from '@/features/participant-shell/components/AlertBar/alertTypes'
import { ShellLayout } from '@/features/participant-shell/ShellLayout'
import { resetPortalViewTelemetry } from '../../hooks/usePortalViewTelemetry'
import { FIXTURE_TITLES, registerFixtureModules } from '../../layout/testing'
import { portalForChannels } from '../../mocks'
import '../../index'
import { hiddenBySheet } from './sheetTestUtils'

vi.mock('../../modules', () => ({}))

const state = vi.hoisted(() => ({ session: null as unknown, alerts: [] as unknown[] }))

vi.mock('@/core/auth', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth')>()),
  useSession: () => state.session,
}))
vi.mock('@/features/participant-shell/components/AlertBar/useAlerts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('@/features/participant-shell/components/AlertBar/useAlerts')
  >()),
  useAlerts: () => state.alerts as readonly Alert[],
}))

const base = {
  personId: null, world: 'participant', scope: 'exercise', exerciseId: 'ex-mock-0001',
  isLead: false, accountId: 'eph-1', actingHumanId: 'eph-1', role: 'participant',
  isReadOnly: true, expiresAt: '2099-01-01T00:00:00Z',
}
const SHARED = base as unknown as Session
const PARTICIPANT = { ...base, isReadOnly: false, personaId: 'p1' } as unknown as Session
const SESSIONS: ReadonlyArray<readonly [string, object]> = [
  ['a participant', PARTICIPANT],
  ['a participant with no persona who may write', { ...base, isReadOnly: false }],
  ['a staff controller', { ...base, isReadOnly: false, world: 'staff', role: 'controller' }],
  // `ReadOnlySessionScope` (staff "preview as participant"): read-only, staff role kept.
  ['a staff preview', { ...base, world: 'staff', role: 'controller', personId: 'person-9' }],
  ['a staff preview with no person', { ...base, world: 'staff', role: 'planner' }],
  ['a read-only PIO', { ...base, role: 'pio' }],
  ['a narrowed named person', { ...base, personId: 'person-9' }],
]

const ALERTS: Alert[] = [
  {
    id: 'a1', severity: 'emergency', message: 'Evacuate the river district.',
    scenarioTime: '2026-10-29T18:00:00Z',
  },
  {
    id: 'a2', severity: 'advisory', message: 'Boil water advisory.',
    scenarioTime: '2026-10-29T17:00:00Z',
  },
]

registerFixtureModules()
for (const id of ['social', 'news'] as const) {
  registerChannel({
    id,
    pathPrefix: id === 'social' ? '/' : `/${id}`,
    element: <h1>{id}</h1>,
    themeScope: ({ children }) => <>{children}</>,
  })
}

const realGet = api.get.bind(api)
let portalFails = false
let portalCalls = 0

// The portal page loads on demand. Compiling it inside a test's 5 s `findBy*` wait is slow on a
// loaded machine, so it is loaded here, under its own timeout, and the page renders straight away.
// `preload` never rejects: a failed load leaves the page to load on demand, as in the app.
beforeAll(async () => {
  const preload = getRegisteredChannels().find(channel => channel.id === 'portal')?.preload
  if (preload === undefined) throw new Error('The portal channel is not registered with a preload')
  await preload()
}, 60_000)

beforeEach(() => {
  state.session = SHARED
  state.alerts = []
  portalFails = false
  portalCalls = 0
  resetTelemetryBuffer()
  resetPortalViewTelemetry()
  setExerciseClock({ scenarioNow: () => new Date('2026-10-29T18:32:00Z') })
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  vi.spyOn(api, 'get').mockImplementation(((url: string, config?: unknown) => {
    if (url === '/channel-nav-config') {
      return Promise.resolve({
        status: 200,
        data: {
          channels: ['social', 'portal', 'news'].map(id => (
            { id, label: id, icon: id, enabled: true }
          )),
          currentChannelId: 'social',
          hideWhenSingleChannel: false,
        },
      })
    }
    if (url === '/portal') {
      portalCalls += 1
      if (portalFails) return Promise.reject(new Error('offline'))
      return Promise.resolve({
        status: 200,
        data: { ...portalForChannels(['social', 'news']), hasResources: true },
      })
    }
    return realGet(url, config as never)
  }) as typeof api.get)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetExerciseClock()
})

let go: (to: string) => void = () => {}

function Where() {
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    go = to => { void navigate(to) }
  }, [navigate])
  return <output data-testid="where">{`${pathname}${search}`}</output>
}

function mount(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={client}>
        <ExerciseContextProvider>
          <BrandThemeProvider>
            <ShellLayout><ChannelRouter /></ShellLayout>
          </BrandThemeProvider>
          <Where />
        </ExerciseContextProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

const where = () => screen.getByTestId('where').textContent
const root = () => screen.getByTestId('pulse-shell-root')
const page = () => screen.findByRole('heading', { level: 1, name: /Fairhaven\s*Today/ })

describe('who gets the display', () => {
  it('the shared view-only session on ?display=1: kiosk shell, frame, chip, no chrome or nav', async () => {
    mount('/portal?display=1')
    await page()
    expect(root()).toHaveAttribute('data-shell-variant', 'kiosk')
    expect(screen.getByTestId('kiosk-frame'))
      .toContainElement(screen.getByRole('heading', { level: 1 }))
    expect(screen.getByTestId('pulse-shell-kiosk-exercise-chip')).toHaveTextContent('EXERCISE')
    expect(screen.getAllByText('EXERCISE', { exact: true })).toHaveLength(1)
    expect(screen.queryByTestId('pulse-compliance-chrome-top')).not.toBeInTheDocument()
    expect(screen.queryByTestId('pulse-channel-nav-strip')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /sign out/i })).not.toBeInTheDocument()
    expect(screen.getByTestId('pulse-alert-bar')).toBeInTheDocument()
    expect(screen.queryByTestId('portal-alerts-entry')).not.toBeInTheDocument()
  })

  it('the landing address carries display=1 to the display', async () => {
    mount('/?display=1')
    await page()
    expect(where()).toBe('/portal?display=1')
    expect(screen.getByTestId('kiosk-frame')).toBeInTheDocument()
  })

  it.each(['/portal', '/portal?display=0', '/portal?display=true'])(
    'the shared session on %s gets the normal portal',
    async path => {
      mount(path)
      await page()
      expect(root()).not.toHaveAttribute('data-shell-variant', 'kiosk')
      expect(screen.queryByTestId('kiosk-frame')).not.toBeInTheDocument()
      expect(screen.getByTestId('pulse-channel-nav-strip')).toBeInTheDocument()
      expect(await screen.findByTestId('pulse-compliance-chrome-top')).toBeInTheDocument()
    },
  )

  it.each(SESSIONS)('%s with ?display=1 gets the normal portal and chrome', async (_name, session) => {
    state.session = session
    mount('/portal?display=1')
    await page()
    expect(root()).not.toHaveAttribute('data-shell-variant', 'kiosk')
    expect(screen.queryByTestId('kiosk-frame')).not.toBeInTheDocument()
    expect(screen.queryByTestId('pulse-shell-kiosk-exercise-chip')).not.toBeInTheDocument()
    expect(screen.getByTestId('pulse-channel-nav-strip')).toBeInTheDocument()
  })

  it('chrome and the chip are never both off (NFR-008)', async () => {
    expect(isWatermarkRequired({ enabled: true, watermark: false } as never, 'kiosk')).toBe(true)
    for (const path of ['/portal?display=1', '/portal']) {
      const view = mount(path)
      await page()
      await waitFor(() => {
        const chip = screen.queryByTestId('pulse-shell-kiosk-exercise-chip')
        const chrome = screen.queryByTestId('pulse-compliance-chrome-top')
        expect(chip ?? chrome).not.toBeNull()
      })
      view.unmount()
    }
  })
})

describe('the Resources shelf is not on the display', () => {
  it('no link and no footer on the display, both on the normal page', async () => {
    const view = mount('/portal?display=1')
    await page()
    expect(screen.queryByText(/exercise materials/i)).not.toBeInTheDocument()
    expect(document.querySelector('footer')).toBeNull()
    view.unmount()
    mount('/portal')
    await page()
    expect(screen.getAllByRole('link', { name: 'Exercise materials' }).length).toBeGreaterThan(0)
  })

  it.each(['/portal/resources?display=1', '/portal/resources/r1?display=1'])(
    '%s goes back to the display',
    async path => {
      mount(path)
      await page()
      expect(where()).toBe('/portal?display=1')
      expect(screen.getByTestId('kiosk-frame')).toBeInTheDocument()
    },
  )

  it('a participant keeps the shelf, parameter or not', async () => {
    state.session = PARTICIPANT
    mount('/portal/resources?display=1')
    await waitFor(() => expect(screen.getAllByRole('heading', { level: 1 }).length).toBe(1))
    expect(where()).toBe('/portal/resources?display=1')
    expect(screen.queryByTestId('kiosk-frame')).not.toBeInTheDocument()
  })
})

describe('non-interactive, read-only, silent', () => {
  it('has no tabbable or activatable control, alert bar included', async () => {
    state.alerts = ALERTS
    mount('/portal?display=1')
    await page()
    // The display shows the kiosk board (story 19), never the module layout.
    await screen.findByTestId('kiosk-portal-board')
    expect(screen.queryByRole('heading', { name: FIXTURE_TITLES.topStories })).not.toBeInTheDocument()
    await waitFor(() => {
      expect(root().querySelectorAll('a[href], button:not([disabled]), input:not([disabled])'))
        .toHaveLength(0)
      expect(root().querySelectorAll('[tabindex]:not([tabindex="-1"])')).toHaveLength(0)
    })
    // The other active alert is listed out; there is no "+N more" to press.
    expect(screen.queryByTestId('pulse-alert-bar-more-chip')).not.toBeInTheDocument()
    expect(screen.getByTestId('pulse-alert-bar-stack')).toHaveTextContent('Boil water advisory.')
    expect(hiddenBySheet(screen.getByTestId('pulse-alert-bar-details'))).toBe(true)
    expect(hiddenBySheet(screen.getByTestId('pulse-alert-bar'))).toBe(false)
    const sheet = [...document.querySelectorAll('style')].map(s => s.textContent).join('\n')
    expect(sheet).toContain('html, body { overflow: hidden; }')
    expect(sheet).toMatch(
      /pulse-alert-bar"\] span[^{]*\{\s*font-size: var\(--kiosk-alert-type, 1\.4584vw\) !important/,
    )
  })

  it('fits the alert bar to the screen', async () => {
    state.alerts = ALERTS
    mount('/portal?display=1')
    await page()
    expect(screen.getByTestId('pulse-alert-bar').style.getPropertyValue('--kiosk-alert-type'))
      .toBe('1.4584vw')
  })

  it('gives the alert bar its controls back when the frame leaves', async () => {
    state.alerts = ALERTS
    mount('/portal?display=1')
    await page()
    await waitFor(() =>
      expect(screen.getByTestId('pulse-alert-bar-details')).not.toHaveAttribute('href'))
    act(() => go('/portal'))
    await waitFor(() => expect(screen.queryByTestId('kiosk-frame')).not.toBeInTheDocument())
    expect(screen.getByTestId('pulse-alert-bar-more-chip')).toBeEnabled()
    expect(screen.getByTestId('pulse-alert-bar-details')).toHaveAttribute('href')
  })

  it('neutralises content that arrives later, and its clicks do nothing', async () => {
    mount('/portal?display=1')
    await page()
    const body = screen.getByTestId('kiosk-body')
    const onClick = vi.fn()
    const late = document.createElement('a')
    late.href = '/news/x'
    late.tabIndex = 0
    late.textContent = 'late link'
    late.addEventListener('click', onClick)
    act(() => { body.firstElementChild?.appendChild(late) })
    await waitFor(() => expect(late).not.toHaveAttribute('href'))
    expect(late).toHaveAttribute('tabindex', '-1')
    fireEvent.click(late)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('emits no telemetry and makes no write', async () => {
    const writes = (['post', 'put', 'patch', 'delete'] as const).map(method => vi.spyOn(api, method))
    mount('/portal?display=1')
    await page()
    // The display shows the kiosk board (story 19), never the module layout.
    await screen.findByTestId('kiosk-portal-board')
    expect(screen.queryByRole('heading', { name: FIXTURE_TITLES.topStories })).not.toBeInTheDocument()
    for (const link of screen.getByTestId('kiosk-body').querySelectorAll('a')) fireEvent.click(link)
    expect(getEmittedTelemetryEvents()).toEqual([])
    for (const write of writes) expect(write).not.toHaveBeenCalled()
  })

  it('the normal page still counts its view (the control)', async () => {
    mount('/portal')
    await page()
    await waitFor(() =>
      expect(getEmittedTelemetryEvents().map(e => e.eventType)).toContain('portal_view'))
  })

  it('has no serious accessibility violation', async () => {
    state.alerts = ALERTS
    const { container } = mount('/portal?display=1')
    await page()
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})

describe('dateline and first load', () => {
  it('shows the scenario time in the exercise zone, never the wall clock', async () => {
    mount('/portal?display=1')
    await page()
    const dateline = within(screen.getByTestId('kiosk-dateline')).getByTestId('scenario-dateline')
    // 18:32Z in the exercise zone (America/New_York, EDT).
    expect(dateline).toHaveTextContent('Oct 29, 2026, 2:32 PM')
    expect(dateline.querySelector('time')).toHaveAttribute('dateTime', '2026-10-29T18:32:00.000Z')
  })

  it('a failing first load shows no error or button, and retries with backoff', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    portalFails = true
    mount('/portal?display=1')
    await screen.findByTestId('portal-loading')
    await waitFor(() => expect(portalCalls).toBe(1))
    await act(() => vi.advanceTimersByTimeAsync(5_100))
    expect(portalCalls).toBe(2)
    await act(() => vi.advanceTimersByTimeAsync(5_100))
    expect(portalCalls).toBe(2)
    expect(screen.queryByTestId('portal-unavailable')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument()
    portalFails = false
    await act(() => vi.advanceTimersByTimeAsync(20_000))
    await page()
    expect(portalCalls).toBe(3)
  })
})

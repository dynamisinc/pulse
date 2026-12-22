/**
 * Stories 13 + 14 from the participant's side, on the LIVE alert path: the shell's real
 * `AlertBar`, `useAlerts` and `AlertsHistory`, with `api` mocked at the boundary and the
 * hub faked. The bar sits above the routes, as `ShellLayout` hosts it; the portal
 * composition is the one `WorldStateFrame` documents for story 17.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import axe from 'axe-core'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { api } from '@/core/services/api'
import { AlertBar } from '@/features/participant-shell/components/AlertBar/AlertBar'
import { AlertsHistory } from '@/features/participant-shell/components/AlertBar/AlertsHistory'
import {
  makeQueryClient,
  ok,
  wireAlert,
  type FakeConnection,
} from '@/features/participant-shell/components/AlertBar/liveAlertsTestUtils'
import { ShellContextProvider } from '@/features/participant-shell/mountContract'
import { PortalMasthead } from '../masthead'
import { PortalSkinScope } from '../skin'
import { AlertsEntry, WorldStateFrame } from '.'

const fake = vi.hoisted(() => ({ connection: null as FakeConnection | null }))

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/services/api', () => ({ api: { get: vi.fn() } }))
vi.mock('@/core/auth/tokenStore', () => ({ getAccessToken: () => 'token' }))
vi.mock('@/core/realtime/connection', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/realtime/connection')>()
  const { createFakeConnection: create } = await import(
    '@/features/participant-shell/components/AlertBar/liveAlertsTestUtils'
  )
  fake.connection = create()
  return { ...actual, realtimeConnection: fake.connection }
})
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({
    exerciseId: 'ex-portal-alerts',
    exerciseName: 'Portal Alerts Test',
    timeZone: 'America/New_York',
    status: 'active',
  }),
}))

const NOW = Date.parse('2026-12-02T15:00:00Z')

const flood = wireAlert({
  id: 'flood',
  severity: 'advisory',
  message: 'Flood watch for Zones 2-4',
  scenarioTime: '2026-12-02T14:00:00Z',
})
const tornado = wireAlert({
  id: 'tornado',
  severity: 'emergency',
  message: 'Tornado warning: take shelter now',
  scenarioTime: '2026-12-02T14:45:00Z',
  href: '/weather/weather-desk/tornado-warning-1',
})

let serverActive = [flood, tornado]

beforeEach(() => {
  serverActive = [flood, tornado]
  fake.connection?.reset()
  setExerciseClock({ scenarioNow: () => new Date(NOW) })
  vi.mocked(api.get).mockReset()
  vi.mocked(api.get).mockImplementation(url => Promise.resolve(ok(
    url === '/alerts/history'
      ? { alerts: [tornado, flood], nextCursor: null }
      : { alerts: serverActive },
  )))
})

afterEach(() => resetExerciseClock())

function mount() {
  return render(
    <QueryClientProvider client={makeQueryClient()}>
      <ShellContextProvider value={{ variant: 'full', scenarioNow: new Date(NOW) }}>
        <MemoryRouter initialEntries={['/portal']}>
          <AlertBar />
          <Routes>
            <Route
              path="/portal"
              element={(
                <PortalSkinScope>
                  <WorldStateFrame>
                    <PortalMasthead
                      masthead={{ name: 'Atlanta Today', tagline: null, logo: null }}
                      alertsEntry={<AlertsEntry />}
                    />
                    <main />
                  </WorldStateFrame>
                </PortalSkinScope>
              )}
            />
            <Route path="/alerts" element={<AlertsHistory />} />
            <Route path="/weather/*" element={<p>the warning itself</p>} />
          </Routes>
        </MemoryRouter>
      </ShellContextProvider>
    </QueryClientProvider>,
  )
}

const entry = () => screen.getByRole('link', { name: /^Alerts/ })
const state = () => screen.getByTestId('portal-world-state').getAttribute('data-world-state')

function push(alerts: readonly unknown[]) {
  act(() => fake.connection?.emit('AlertsChanged', { alerts }))
}

describe('AlertsEntry (story 14)', () => {
  it('is a real link to /alerts in the masthead slot, with a bell and the count as text', async () => {
    mount()
    await waitFor(() => expect(entry()).toHaveTextContent('Alerts (2)'))
    expect(entry().tagName).toBe('A')
    expect(entry()).toHaveAttribute('href', '/alerts')
    expect(entry()).toHaveAccessibleName('Alerts (2)')
    expect(entry().querySelector('svg[data-icon="bell"]')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByTestId('portal-masthead-alerts-entry')).toContainElement(entry())
  })

  it('stays, with no count and no badge, when nothing is active', async () => {
    serverActive = []
    mount()
    await waitFor(() => expect(api.get).toHaveBeenCalled())
    expect(entry()).toHaveAccessibleName('Alerts')
    expect(entry().textContent).toBe('Alerts')
    expect(state()).toBe('normal')
  })

  it('a late joiner sees the bar, the count and the history path', async () => {
    const user = userEvent.setup()
    mount()
    await waitFor(() => expect(entry()).toHaveTextContent('Alerts (2)'))
    expect(screen.getByTestId('pulse-alert-bar')).toHaveTextContent(tornado.message)

    entry().focus()
    await user.keyboard('{Enter}')

    const history = await screen.findByText(flood.message)
    const page = history.closest('ul, ol')
    expect(page).not.toBeNull()
    const rows = within(page as HTMLElement).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent(tornado.message)
    expect(rows[0]).toHaveTextContent('EMERGENCY')
    // 14:45Z on the exercise clock, in the exercise zone.
    expect(rows[0]).toHaveTextContent('9:45')
    expect(rows[0]?.querySelector('svg')).not.toBeNull()
    expect(rows[1]).toHaveTextContent(flood.message)
  })

  it('the bar\'s "Details" goes to the alert\'s href; the entry always goes to history', async () => {
    const user = userEvent.setup()
    mount()
    await waitFor(() => expect(entry()).toHaveTextContent('Alerts (2)'))
    expect(entry()).toHaveAttribute('href', '/alerts')

    await user.click(screen.getByTestId('pulse-alert-bar-details'))
    expect(await screen.findByText('the warning itself')).toBeInTheDocument()
  })

  it('follows each push with the bar, without a live region of its own', async () => {
    mount()
    await waitFor(() => expect(entry()).toHaveTextContent('Alerts (2)'))

    push([flood])
    await waitFor(() => expect(entry()).toHaveTextContent('Alerts (1)'))
    push([])
    await waitFor(() => expect(entry().textContent).toBe('Alerts'))

    const slot = screen.getByTestId('portal-masthead-alerts-entry')
    expect(slot.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull()
    expect(slot.closest('[aria-live]')).toBeNull()
  })
})

describe('one bar, one world state (story 13)', () => {
  it('has exactly one status region, the shell bar\'s, above the masthead', async () => {
    mount()
    await waitFor(() => expect(state()).toBe('emergency'))
    const status = screen.getAllByRole('status')
    expect(status).toHaveLength(1)
    expect(screen.getByTestId('pulse-alert-bar')).toContainElement(status[0] ?? null)
    expect(screen.getByTestId('portal-world-state')).not.toContainElement(status[0] ?? null)
    expect(
      screen.getByTestId('pulse-alert-bar')
        .compareDocumentPosition(screen.getByTestId('portal-masthead'))
      & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    // Severity is in words on the bar, so the mood carries nothing alone.
    expect(screen.getByTestId('pulse-alert-bar')).toHaveTextContent('EMERGENCY')
  })

  it('recomputes from each replaced set, back to normal', async () => {
    mount()
    await waitFor(() => expect(state()).toBe('emergency'))
    push([flood])
    await waitFor(() => expect(state()).toBe('advisory'))
    push([])
    await waitFor(() => expect(state()).toBe('normal'))
    push([tornado])
    await waitFor(() => expect(state()).toBe('emergency'))
  })

  it('axe reports no violations with alerts active (contrast is computed separately)', async () => {
    const { container } = mount()
    await waitFor(() => expect(entry()).toHaveTextContent('Alerts (2)'))
    const results = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })
    expect(results.violations.map(v => `${v.id}: ${v.help}`)).toEqual([])
  })
})

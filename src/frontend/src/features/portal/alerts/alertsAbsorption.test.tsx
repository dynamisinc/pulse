/**
 * Stories 13 + 14 from the participant's side, on the LIVE alert path: the shell's real
 * `AlertBar`, its subscription and the `/alerts` page, with `api` mocked at the boundary and the
 * hub faked. The bar sits above the routes, as `ShellLayout` hosts it; the portal
 * composition is the one `WorldStateFrame` documents for story 17.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HubConnectionState } from '@microsoft/signalr'
import { QueryClientProvider } from '@tanstack/react-query'
import axe from 'axe-core'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import { telemetryEventV0Schema } from '@/core/telemetry/schema'
import { api } from '@/core/services/api'
import { AlertBar } from '@/features/participant-shell/components/AlertBar/AlertBar'
import { AlertsPage } from '@/features/participant-shell/channelRouter/AlertsPage'
import {
  makeQueryClient,
  ok,
  wireAlert,
  type FakeConnection,
} from '@/features/participant-shell/components/AlertBar/liveAlertsTestUtils'
import { ShellContextProvider } from '@/features/participant-shell/mountContract'
import { PORTAL_LINK_CLICK_TARGETS } from '../contract'
import { PortalMasthead } from '../masthead'
import { PortalSkinScope } from '../skin'
import { AlertsEntry, WorldStateFrame } from '.'

const fake = vi.hoisted(() => ({ connection: null as FakeConnection | null }))

vi.mock('@/core/auth', () => ({ useSession: () => ({ accountId: 'acct-alerts' }) }))
vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/services/api', () => ({ api: { get: vi.fn() } }))
vi.mock('@/core/auth/tokenStore', () => ({
  getAccessToken: () => 'token',
  isPageIdentityCurrent: () => true,
}))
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
  resetTelemetryBuffer()
  setExerciseClock({ scenarioNow: () => new Date(NOW) })
  vi.mocked(api.get).mockReset()
  vi.mocked(api.get).mockImplementation(url => Promise.resolve(ok(
    url === '/alerts/history'
      ? { alerts: [tornado, flood], nextCursor: null }
      : { alerts: serverActive },
  )))
})

afterEach(() => resetExerciseClock())

function mount(client = makeQueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <ShellContextProvider value={{ variant: 'full', scenarioNow: new Date(NOW) }}>
        <MemoryRouter initialEntries={['/portal']}>
          <AlertBar />
          <Routes>
            <Route
              path="/portal"
              element={(
                <PortalSkinScope>
                  <WorldStateFrame
                    masthead={(
                      <PortalMasthead
                        masthead={{ name: 'Atlanta Today', tagline: null, logo: null }}
                        alertsEntry={<AlertsEntry />}
                      />
                    )}
                  >
                    <main />
                  </WorldStateFrame>
                </PortalSkinScope>
              )}
            />
            <Route path="/alerts" element={<AlertsPage />} />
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
    mount()
    await waitFor(() => expect(entry()).toHaveTextContent('Alerts (2)'))

    push([])
    await waitFor(() => expect(entry().textContent).toBe('Alerts'))
    expect(entry()).toHaveAccessibleName('Alerts')
    expect(entry().textContent).toBe('Alerts')
    expect(state()).toBe('normal')
  })

  it('a cold load with nothing active settles to "Alerts" and normal', async () => {
    serverActive = []
    const client = makeQueryClient()
    mount(client)
    await waitFor(() => expect(
      client.getQueryCache().findAll().map(query => query.state.data),
    ).toContainEqual([]))

    expect(entry().textContent).toBe('Alerts')
    expect(state()).toBe('normal')
    expect(bar().getAttribute('data-alert-treatment')).toBe('none')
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

  it('one activation emits exactly one contract-valid click event', async () => {
    const user = userEvent.setup()
    mount()
    await waitFor(() => expect(entry()).toHaveTextContent('Alerts (2)'))

    await user.click(entry())

    const events = getEmittedTelemetryEvents()
      .filter(event => event.eventType === 'portal_module_click')
    expect(events).toHaveLength(1)
    expect(telemetryEventV0Schema.safeParse(events[0]).success).toBe(true)
    const [link] = PORTAL_LINK_CLICK_TARGETS
    expect(events[0]?.channel).toBe('portal')
    expect(events[0]?.target).toEqual({ entityType: link.entityType, entityId: link.entityIds[0] })
    expect(events[0]?.actor).toMatchObject({ kind: 'participant', participantId: 'acct-alerts' })
    expect(events[0]?.payload).toBeUndefined()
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

const bar = () => screen.getByTestId('pulse-alert-bar')

/** How many alerts the bar is showing: the band counts them, the ticker rotates them. */
async function barAlertCount(): Promise<number> {
  const treatment = bar().getAttribute('data-alert-treatment')
  if (treatment === 'none') return 0
  if (treatment === 'band') {
    const more = screen.queryByTestId('pulse-alert-bar-more-chip')?.textContent ?? ''
    return 1 + Number(/\d+/.exec(more)?.[0] ?? 0)
  }
  const seen = new Set<string>()
  for (let turn = 0; turn < 4; turn += 1) {
    seen.add(screen.getByTestId('pulse-alert-bar-message').textContent ?? '')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3500)
    })
  }
  return seen.size
}

describe('the portal agrees with the bar (stories 13 + 14)', () => {
  afterEach(() => vi.useRealTimers())

  it('the entry count and the emergency state match the bar after every push', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const notice = wireAlert({ id: 'notice', severity: 'info', message: 'Road closed' })
    const second = wireAlert({ id: 'second', severity: 'emergency', message: 'Evacuate Zone 1' })
    mount()
    await waitFor(() => expect(entry()).toHaveTextContent('Alerts (2)'))

    for (const alerts of [
      [flood, tornado], [flood, tornado, notice, second], [flood, notice], [flood], [],
      [tornado],
    ]) {
      push(alerts)
      const label = alerts.length === 0 ? 'Alerts' : `Alerts (${alerts.length})`
      await waitFor(() => expect(entry().textContent).toBe(label))
      expect(await barAlertCount()).toBe(alerts.length)
      expect(state() === 'emergency').toBe(bar().getAttribute('data-alert-treatment') === 'band')
    }
  })
})

describe('one reconnect, one read (W-3)', () => {
  const activeReads = () => vi.mocked(api.get).mock.calls.filter(call => call[0] === '/alerts').length
  const settle = () => act(async () => {
    await new Promise(resolve => setTimeout(resolve, 20))
  })
  const transition = (next: HubConnectionState) => act(() => fake.connection?.transition(next))

  it('reads the active set once per reconnect, with the bar and both portal readers', async () => {
    mount()
    await waitFor(() => expect(entry()).toHaveTextContent('Alerts (2)'))
    transition(HubConnectionState.Connected)
    await settle()
    const before = activeReads()

    transition(HubConnectionState.Reconnecting)
    serverActive = [flood]
    transition(HubConnectionState.Connected)

    await waitFor(() => expect(entry()).toHaveTextContent('Alerts (1)'))
    await settle()
    expect(activeReads()).toBe(before + 1)
    expect(state()).toBe('advisory')
    expect(fake.connection?.handlerCount('AlertsChanged')).toBe(1)
  })
})

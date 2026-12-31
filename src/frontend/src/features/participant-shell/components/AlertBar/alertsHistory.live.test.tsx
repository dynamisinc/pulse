/**
 * The `/alerts` history against the live push: the record must never end up without a warning
 * the bar is showing. Real `useAlerts` (as the bar mounts it) beside the real `AlertsHistory`,
 * with `api` mocked and the shared hub faked.
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import { HubConnectionState } from '@microsoft/signalr'
import { QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { AlertsHistory } from './AlertsHistory'
import { useAlerts } from './useAlerts'
import { makeQueryClient, ok, wireAlert, type FakeConnection } from './liveAlertsTestUtils'

const fake = vi.hoisted(() => ({ connection: null as FakeConnection | null }))

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/services/api', () => ({ api: { get: vi.fn() } }))
vi.mock('@/core/auth/tokenStore', () => ({
  getAccessToken: () => 'token',
  isPageIdentityCurrent: () => true,
}))
vi.mock('@/core/realtime/connection', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/realtime/connection')>()
  const { createFakeConnection: create } = await import('./liveAlertsTestUtils')
  fake.connection = create()
  return { ...actual, realtimeConnection: fake.connection }
})
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-history', timeZone: 'UTC' }),
}))

const old = wireAlert({ id: 'old', message: 'Road closed on Main' })
const warning = wireAlert({ id: 'new', severity: 'emergency', message: 'Evacuate Zone 1 now' })
const page = (...alerts: unknown[]) => ok({ alerts, nextCursor: null })

let history: () => Promise<unknown>
let active: () => Promise<unknown>

beforeEach(() => {
  fake.connection?.reset()
  history = () => Promise.resolve(page(old))
  active = () => Promise.resolve(ok({ alerts: [old] }))
  vi.mocked(api.get).mockReset()
  vi.mocked(api.get).mockImplementation(
    url => (url === '/alerts/history' ? history() : active()) as ReturnType<typeof api.get>,
  )
})

function Bar() {
  return <p data-testid="bar">{useAlerts().map(alert => alert.id).join()}</p>
}

function mount() {
  return render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter>
        <Bar />
        <AlertsHistory />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** A read that stays open until released, answering with what the server had when it started. */
function held(answer: unknown) {
  let release: () => void = () => {}
  const promise = new Promise(resolve => {
    release = () => resolve(answer)
  })
  return { promise, release: () => release() }
}

const settle = () => act(async () => {
  await new Promise(resolve => setTimeout(resolve, 20))
})

describe('/alerts history and the push', () => {
  it('shows a warning pushed while its first read was still open', async () => {
    const first = held(page(old))
    history = () => first.promise
    mount()
    await waitFor(() => expect(screen.getByTestId('bar')).toHaveTextContent('old'))

    history = () => Promise.resolve(page(warning, old))
    act(() => fake.connection?.emit('AlertsChanged', { alerts: [warning, old] }))
    await settle()
    act(() => first.release())
    await settle()

    expect(screen.getByTestId('pulse-alerts-history')).toHaveTextContent(warning.message)
  })

  it('reads both again when the hub connects while the first reads are still open', async () => {
    const firstHistory = held(page(old))
    const firstActive = held(ok({ alerts: [old] }))
    history = () => firstHistory.promise
    active = () => firstActive.promise
    mount()

    history = () => Promise.resolve(page(warning, old))
    active = () => Promise.resolve(ok({ alerts: [warning, old] }))
    act(() => fake.connection?.transition(HubConnectionState.Connected))
    await settle()
    act(() => {
      firstHistory.release()
      firstActive.release()
    })
    await settle()

    expect(screen.getByTestId('bar')).toHaveTextContent('new')
    expect(screen.getByTestId('pulse-alerts-history')).toHaveTextContent(warning.message)
  })

  it('"Try again" reads the history again after a failure', async () => {
    history = () => Promise.reject(new Error('offline'))
    mount()
    const retry = await screen.findByRole('button', { name: 'Try again' })

    history = () => Promise.resolve(page(warning, old))
    act(() => retry.click())

    expect(await screen.findByText(warning.message)).toBeInTheDocument()
    expect(screen.queryByTestId('pulse-alerts-history-error')).not.toBeInTheDocument()
  })

  it.each([
    ['the first read failed', false],
    ['a later re-read failed', true],
  ])('%s: "Try again" keeps focus while reading and ignores presses', async (_label, loaded) => {
    if (!loaded) history = () => Promise.reject(new Error('offline'))
    mount()
    if (loaded) {
      await screen.findByText(old.message)
      history = () => Promise.reject(new Error('offline'))
      act(() => fake.connection?.emit('AlertsChanged', { alerts: [warning, old] }))
    }
    const retry = await screen.findByRole('button', { name: 'Try again' })
    expect(screen.getByRole('alert')).toHaveTextContent('Alerts can’t be shown right now.')
    let fail: () => void = () => {}
    history = () => new Promise((_resolve, reject) => {
      fail = () => reject(new Error('offline'))
    })
    const reads = () => vi.mocked(api.get).mock.calls
      .filter(([url]) => url === '/alerts/history').length
    const before = reads()

    retry.focus()
    act(() => retry.click())
    await settle()
    expect(retry).toHaveTextContent('Trying again…')
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    expect(retry).not.toBeDisabled()
    expect(retry).toHaveFocus()
    expect(screen.getByTestId('pulse-alerts-history')).toHaveAttribute('aria-busy', 'true')
    act(() => retry.click())
    await settle()
    expect(reads()).toBe(before + 1)

    const announced = screen.getByRole('alert')
    await act(async () => fail())
    await settle()
    // A new node, so the same words are announced again.
    expect(screen.getByRole('alert')).not.toBe(announced)
    expect(retry).toHaveTextContent('Try again')
    expect(retry).toHaveFocus()
  })

  it('never says none were issued while an empty list is being read again', async () => {
    history = () => Promise.resolve(page())
    active = () => Promise.resolve(ok({ alerts: [] }))
    mount()
    expect(await screen.findByTestId('pulse-alerts-history-empty')).toBeInTheDocument()

    const reread = held(page(warning))
    history = () => reread.promise
    act(() => fake.connection?.emit('AlertsChanged', { alerts: [warning] }))
    await settle()

    expect(screen.getByTestId('bar')).toHaveTextContent('new')
    expect(screen.queryByTestId('pulse-alerts-history-empty')).not.toBeInTheDocument()
    expect(screen.getByTestId('pulse-alerts-history-loading')).toBeInTheDocument()
    act(() => reread.release())
    await settle()
    expect(screen.getByTestId('pulse-alerts-history')).toHaveTextContent(warning.message)
  })

  it('shows the error state, not the old list, when the re-read after a push fails', async () => {
    mount()
    expect(await screen.findByText(old.message)).toBeInTheDocument()

    history = () => Promise.reject(new Error('offline'))
    act(() => fake.connection?.emit('AlertsChanged', { alerts: [warning, old] }))

    expect(await screen.findByTestId('pulse-alerts-history-error')).toBeInTheDocument()
    expect(screen.queryByText(old.message)).not.toBeInTheDocument()
  })
})

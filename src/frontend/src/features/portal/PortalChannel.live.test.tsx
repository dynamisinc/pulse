/**
 * Story 17 (#781) AC "Live updates" (PRT-006): the mounted `PortalChannel` under the shell's
 * real `AlertBar`, with a fake hub. A fixture module on the real `useContentList` stands in for
 * 09-12 (their own live coverage is story 23): publishes, retractions, alerts and the clock all
 * reach the open page, and a reconnect converges on the server's state.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { HubConnectionState } from '@microsoft/signalr'
import { QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { useContentList } from '@/features/channels/data/useContentList'
import { retractedFrame, summary } from '@/features/channels/data/dataTestUtils'
import { AlertBar } from '@/features/participant-shell/components/AlertBar/AlertBar'
import {
  makeQueryClient,
  ok,
  wireAlert,
  type FakeConnection,
} from '@/features/participant-shell/components/AlertBar/liveAlertsTestUtils'
import { ShellContextProvider } from '@/features/participant-shell/mountContract'
import { ModuleFrame, registerPortalModule, type PortalModuleProps } from './layout'
import { PortalChannel } from './PortalChannel'

const fake = vi.hoisted(() => ({ connection: null as FakeConnection | null }))

vi.mock('@/core/auth', () => ({
  useSession: () => ({ accountId: 'acct-live', actingHumanId: 'acct-live', isReadOnly: false }),
}))
vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/services/api', () => ({ api: { get: vi.fn() } }))
vi.mock('@/core/auth/tokenStore', () => ({
  getAccessToken: () => 'token',
  isPageIdentityCurrent: () => true,
}))
vi.mock('@/core/realtime/connection', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/realtime/connection')>()
  const { createFakeConnection } = await import(
    '@/features/participant-shell/components/AlertBar/liveAlertsTestUtils'
  )
  fake.connection = createFakeConnection()
  return { ...actual, realtimeConnection: fake.connection }
})
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({
    exerciseId: 'ex-portal-live',
    exerciseName: 'Portal Live Test',
    timeZone: 'America/New_York',
    status: 'active',
  }),
}))

function Headlines({ moduleId }: PortalModuleProps) {
  const { items, status } = useContentList({ channelId: 'news' })
  return (
    <ModuleFrame moduleId={moduleId} title="Top Stories" status={status === 'ready' ? 'ready' : 'loading'}>
      <ul>{items.map(item => <li key={item.id}>{item.headline}</li>)}</ul>
    </ModuleFrame>
  )
}
registerPortalModule({ id: 'topStories', channelId: 'news', region: 'lead', order: 1, Component: Headlines })

const first = summary({ headline: 'First story' })
const second = summary({ headline: 'Second story', publishedScenarioTime: '2026-12-02T14:10:00Z' })
const missed = summary({ headline: 'Missed during the gap', publishedScenarioTime: '2026-12-02T14:20:00Z' })

let serverContent = [first]

beforeEach(() => {
  serverContent = [first]
  fake.connection?.reset()
  vi.mocked(api.get).mockReset()
  vi.mocked(api.get).mockImplementation(url => {
    if (url === '/portal') {
      return Promise.resolve(ok({
        masthead: { name: 'Fairhaven Today', tagline: null, logo: null },
        layoutKey: 'anchor',
        modules: [{ id: 'topStories', channelId: 'news' }],
        skinOverrides: null,
        hasResources: false,
      }))
    }
    if (url.startsWith('/channels/news/content')) {
      return Promise.resolve(ok({ items: serverContent, nextCursor: null }))
    }
    if (url === '/channel-nav-config') {
      return Promise.resolve(ok({
        channels: [
          { id: 'portal', label: 'Portal', icon: 'portal', enabled: true },
          { id: 'news', label: 'News', icon: 'news', enabled: true },
        ],
        currentChannelId: 'portal',
        hideWhenSingleChannel: false,
      }))
    }
    return Promise.resolve(ok({ alerts: [] }))
  })
})

function tree(client: ReturnType<typeof makeQueryClient>, now: string) {
  return (
    <QueryClientProvider client={client}>
      <ShellContextProvider value={{ variant: 'full', scenarioNow: new Date(now) }}>
        <MemoryRouter initialEntries={['/portal']}>
          <AlertBar />
          <PortalChannel />
        </MemoryRouter>
      </ShellContextProvider>
    </QueryClientProvider>
  )
}

const emit = (event: string, payload: unknown) => act(() => fake.connection?.emit(event, payload))
const stories = () => within(screen.getByRole('main')).queryAllByRole('listitem').map(li => li.textContent)

describe('portal live updates', () => {
  it('follows publishes, retractions, alerts, the clock and a reconnect without a reload', async () => {
    const client = makeQueryClient()
    const view = render(tree(client, '2026-12-02T15:00:00Z'))
    await waitFor(() => expect(stories()).toEqual(['First story']))
    act(() => fake.connection?.transition(HubConnectionState.Connected))

    serverContent = [second, first]
    emit('ContentPublished', second)
    await waitFor(() => expect(stories()).toEqual(['Second story', 'First story']))

    serverContent = [second]
    emit('ContentRetracted', retractedFrame(first))
    await waitFor(() => expect(stories()).toEqual(['Second story']))

    const state = () => screen.getByTestId('portal-world-state').getAttribute('data-world-state')
    emit('AlertsChanged', { alerts: [wireAlert({ severity: 'emergency', message: 'Take shelter' })] })
    await waitFor(() => expect(state()).toBe('emergency'))
    expect(screen.getByTestId('pulse-alert-bar')).toHaveTextContent('Take shelter')
    expect(screen.getByTestId('portal-alerts-entry')).toHaveTextContent('Alerts (1)')

    const dateline = () => screen.getByTestId('portal-masthead').querySelector('time')?.textContent
    const before = dateline()
    view.rerender(tree(client, '2026-12-03T16:30:00Z'))
    expect(dateline()).not.toBe(before)

    // A push missed while the hub was down: the reconnect reads the server again.
    serverContent = [missed, second]
    act(() => fake.connection?.transition(HubConnectionState.Reconnecting))
    act(() => fake.connection?.transition(HubConnectionState.Connected))
    await waitFor(() => expect(stories()).toEqual(['Missed during the gap', 'Second story']), {
      timeout: 8000,
    })
  })
})

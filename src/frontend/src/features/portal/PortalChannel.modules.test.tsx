/**
 * The portal with its REAL module registrations (`./modules`, not mocked), through the real router
 * and shell, on the app's mock adapters. Only the channel enablement and the session are supplied.
 * `PortalChannel.mount.test.tsx` covers the mount itself with fixture modules.
 */
import { render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { getRegisteredChannels } from '@/features/channels/routing'
import { BrandThemeProvider } from '@/features/participant-shell/BrandThemeProvider'
import { ChannelRouter } from '@/features/participant-shell/channelRouter'
import { ShellLayout } from '@/features/participant-shell/ShellLayout'
import './index'

vi.mock('@/core/auth', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth')>()),
  useSession: () => ({ accountId: 'acct-17', actingHumanId: 'human-17', isReadOnly: false }),
}))

const realGet = api.get.bind(api)
const CHANNELS = ['social', 'portal', 'news', 'press', 'weather']

afterEach(() => vi.restoreAllMocks())

// The portal page and its modules load on demand. Compiling them takes 11-13 s on a loaded
// machine, longer than the 5 s that `findBy*` waits, so they are loaded here, under their own
// timeout, and the page then renders straight away. `preload` never rejects: a failed load
// leaves the page to load on demand, and the assertions below still catch it.
beforeAll(async () => {
  const preload = getRegisteredChannels().find(channel => channel.id === 'portal')?.preload
  if (preload === undefined) throw new Error('The portal channel is not registered with a preload')
  await preload()
}, 60_000)

describe('real modules on the portal', () => {
  it('draws each registered module in the page', async () => {
    vi.spyOn(api, 'get').mockImplementation(((url: string, config?: unknown) => {
      if (url !== '/channel-nav-config') return realGet(url, config as never)
      return Promise.resolve({
        status: 200,
        data: {
          channels: CHANNELS.map(id => ({ id, label: id, icon: id, enabled: true })),
          currentChannelId: 'social',
          hideWhenSingleChannel: false,
        },
      })
    }) as typeof api.get)

    render(
      <MemoryRouter initialEntries={['/portal']}>
        <QueryClientProvider client={new QueryClient()}>
          <ExerciseContextProvider>
            <BrandThemeProvider>
              <ShellLayout><ChannelRouter /></ShellLayout>
            </BrandThemeProvider>
          </ExerciseContextProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    )

    const grid = await screen.findByTestId('portal-layout-grid')
    // The default mocks hold no published press release and no trend, so Press latest and
    // Trending hide (clean hiding). `modules/registrations.test.ts` pins all four registrations.
    for (const name of ['Top Stories', 'Latest from Pulse']) {
      expect(await within(grid).findByRole('heading', { level: 2, name })).toBeInTheDocument()
    }
    expect(await within(grid).findByTestId('top-stories-lead')).toBeInTheDocument()
    expect((await within(grid).findAllByTestId('post-card')).length).toBeGreaterThan(0)
  })
})

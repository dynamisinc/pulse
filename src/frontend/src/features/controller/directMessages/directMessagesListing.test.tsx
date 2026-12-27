/**
 * Direct messages story 05: the registry entry, its launcher listing and the dark-launch switch
 * (AC 3, AC 6).
 */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { api } from '@/core/services/api'
import { StaffRouteTree } from '@/features/app-shell'
import { buildStaffRouteRegistry } from '@/features/staff/staffRouteRegistry'
import { SurfaceLauncher } from '@/features/staffShell/components/SurfaceLauncher'
import { hideChannels, resetOfferedFeatures } from '@/test/offeredFeatures'
import { mockStaffDmSetEnabled, resetStaffDmMock } from './dmStaffMock'

vi.mock('@/core/config/offeredFeatures', async () =>
  (await import('@/test/offeredFeatures')).offeredFeaturesMock())

beforeEach(() => resetStaffDmMock())
afterEach(() => {
  resetOfferedFeatures()
  vi.restoreAllMocks()
})

async function renderLauncher(role: 'controller' | 'evaluator' | 'planner') {
  // Built at import time with the switch on (the mock default).
  const registry = buildStaffRouteRegistry(true)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ExerciseContextProvider>
        <MemoryRouter initialEntries={['/staff/console']}>
          <SurfaceLauncher surfaceName="Test" registry={registry} role={role} />
        </MemoryRouter>
      </ExerciseContextProvider>
    </QueryClientProvider>,
  )
  return userEvent.setup({ delay: null })
}

const item = () => screen.queryByTestId('surface-launcher-item-direct-messages')

describe('registry entry', () => {
  it('admits controllers and evaluators only', () => {
    const entry = buildStaffRouteRegistry(true).find(e => e.id === 'direct-messages')
    expect(entry?.path).toBe('/staff/messages')
    expect([...(entry?.allowedRoles ?? [])].sort()).toEqual(['controller', 'evaluator'])
  })

  it('shows a planner the not-allowed page, never the messages', async () => {
    const get = vi.spyOn(api, 'get')
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <ExerciseContextProvider>
          <MemoryRouter initialEntries={['/staff/messages']}>
            <StaffRouteTree
              routes={buildStaffRouteRegistry(true)}
              role="planner"
              defaultPath="/staff/plan"
            />
          </MemoryRouter>
        </ExerciseContextProvider>
      </QueryClientProvider>,
    )
    expect(await screen.findByText(/not allowed/i, { selector: 'h1' })).toBeInTheDocument()
    expect(get.mock.calls.some(call => String(call[0]).startsWith('/staff/dms'))).toBe(false)
  })
})

describe('launcher listing', () => {
  it.each(['controller', 'evaluator'] as const)(
    'lists the page for the %s once the server answers',
    async role => {
      const user = await renderLauncher(role)
      await user.click(await screen.findByRole('button', { name: /Staff surfaces/ }))
      expect(await screen.findByTestId('surface-launcher-item-direct-messages'))
        .toHaveTextContent('Direct messages')
    },
  )

  it('does not list it while the server answers 404', async () => {
    mockStaffDmSetEnabled(false)
    const get = vi.spyOn(api, 'get')
    const user = await renderLauncher('controller')
    await vi.waitFor(() => expect(get).toHaveBeenCalled())
    await user.click(await screen.findByRole('button', { name: /Staff surfaces/ }))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(item()).toBeNull()
  })

  it('does not list or probe it for a planner', async () => {
    const get = vi.spyOn(api, 'get')
    const user = await renderLauncher('planner')
    await user.click(await screen.findByRole('button', { name: /Staff surfaces/ }))
    expect(item()).toBeNull()
    expect(get.mock.calls.some(call => String(call[0]).startsWith('/staff/dms'))).toBe(false)
  })
})

describe('the offeredFeatures switch', () => {
  it('leaves the entry out of the registry while off', () => {
    hideChannels('direct-messages')
    expect(buildStaffRouteRegistry(true).map(e => e.id)).not.toContain('direct-messages')
  })
})

/**
 * `/staff/top-stories` on the REAL registry (exercise-portal story 22): controller and planner
 * only, and declared only while the Portal channel is offered.
 */
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { describe, it, expect, vi, beforeAll } from 'vitest'
import {
  StaffRouteTree,
  resolveDefaultStaffRoute,
  type StaffRouteRegistry,
  type StaffSurfaceRole,
} from '@/features/app-shell'

// A hoisted flag, not `test/offeredFeatures`: `resetModules` would give the mock a fresh copy.
const portal = vi.hoisted(() => ({ offered: true }))
vi.mock('@/core/config/offeredFeatures', () => ({
  isChannelOffered: (id: string) => id !== 'portal' || portal.offered,
  isScheduledPublishOffered: () => true,
}))
vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@/features/controller/topStoriesBoard', () => ({
  TopStoriesBoardRoute: () => <div data-testid="stub-top-stories" />,
}))

/** Built at import, so each switch state imports it afresh (slow: the whole graph). */
async function loadRegistry(offered: boolean): Promise<StaffRouteRegistry> {
  portal.offered = offered
  vi.resetModules()
  return (await import('./staffRouteRegistry')).buildStaffRouteRegistry(false)
}

let offeredRoutes: StaffRouteRegistry
let hiddenRoutes: StaffRouteRegistry

beforeAll(async () => {
  offeredRoutes = await loadRegistry(true)
  hiddenRoutes = await loadRegistry(false)
}, 240_000)

describe('the Top Stories board entry', () => {
  it.each([
    ['controller', true],
    ['planner', true],
    ['evaluator', false],
    ['orgAdmin', false],
  ] as const)('%s may open it: %s', async (role: StaffSurfaceRole, allowed: boolean) => {
    render(
      <MemoryRouter initialEntries={['/staff/top-stories']}>
        <Routes>
          <Route
            path="*"
            element={(
              <StaffRouteTree
                routes={offeredRoutes}
                role={role}
                defaultPath={resolveDefaultStaffRoute(offeredRoutes, role)?.path ?? '/login'}
              />
            )}
          />
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByTestId(allowed ? 'stub-top-stories' : 'staff-not-allowed-page')).toBeInTheDocument()
    expect(screen.queryByTestId(allowed ? 'staff-not-allowed-page' : 'stub-top-stories')).not.toBeInTheDocument()
  })

  it('is nobody\'s home page', () => {
    const entry = offeredRoutes.find(route => route.id === 'top-stories-board')
    expect(entry?.path).toBe('/staff/top-stories')
    expect(entry?.isDefaultFor).toBeUndefined()
  })

  it('is not declared at all while Portal is hidden, so there is no nav item', () => {
    expect(offeredRoutes.some(route => route.path === '/staff/top-stories')).toBe(true)
    expect(hiddenRoutes.some(route => route.path === '/staff/top-stories')).toBe(false)
  })
})

/**
 * `/staff/portal-setup` on the REAL registry (exercise-portal story 16): controller and planner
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
vi.mock('@/features/controller/portalSetup', () => ({
  PortalSetupRoute: () => <div data-testid="stub-portal-setup" />,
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

describe('the portal setup entry', () => {
  it.each([
    ['controller', true],
    ['planner', true],
    ['evaluator', false],
    ['orgAdmin', false],
  ] as const)('%s may open it: %s', async (role: StaffSurfaceRole, allowed: boolean) => {
    render(
      <MemoryRouter initialEntries={['/staff/portal-setup']}>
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
    expect(await screen.findByTestId(allowed ? 'stub-portal-setup' : 'staff-not-allowed-page')).toBeInTheDocument()
    expect(screen.queryByTestId(allowed ? 'staff-not-allowed-page' : 'stub-portal-setup')).not.toBeInTheDocument()
  })

  it('is nobody\'s home page', () => {
    const entry = offeredRoutes.find(route => route.id === 'portal-setup')
    expect(entry?.path).toBe('/staff/portal-setup')
    expect(entry?.isDefaultFor).toBeUndefined()
  })

  it('sends a typed URL to the role\'s own surface while Portal is hidden', () => {
    render(
      <MemoryRouter initialEntries={['/staff/portal-setup']}>
        <Routes>
          <Route path="/staff/console" element={<div data-testid="default-surface" />} />
          <Route
            path="*"
            element={(
              <StaffRouteTree routes={hiddenRoutes} role="controller" defaultPath="/staff/console" />
            )}
          />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByTestId('default-surface')).toBeInTheDocument()
    expect(screen.queryByTestId('stub-portal-setup')).not.toBeInTheDocument()
  })

  it('is not declared at all while Portal is hidden, so there is no nav item', () => {
    expect(hiddenRoutes.some(route => route.path === '/staff/portal-setup')).toBe(false)
    // Compare without every Portal-gated surface (story 22 declares another).
    const gated = ['portal-setup', 'top-stories-board']
    const ungated = (routes: StaffRouteRegistry) =>
      routes.map(route => route.id).filter(id => !gated.includes(id))
    expect(ungated(hiddenRoutes)).toEqual(ungated(offeredRoutes))
  })
})

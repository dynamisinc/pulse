/**
 * features/staff/staffRouteRegistry.channelContent.test.tsx
 * ---------------------------------------------------------------------------
 * The REAL registry table rendered through the REAL `StaffRouteTree`: `/staff/content` reaches the
 * content authoring route for the three roles the server lets read it, in a mock and a non-mock
 * build, keeps its `?preview=` query, and is not served to an org admin. Only the surface roots
 * are stubbed.
 */
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { describe, it, expect, vi } from 'vitest'
import {
  StaffRouteTree,
  resolveDefaultStaffRoute,
  type StaffSurfaceRole,
} from '@/features/app-shell'
import { buildStaffRouteRegistry } from './staffRouteRegistry'

vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@/features/controller', () => ({
  ControllerConsoleRoute: () => <div data-testid="stub-controller-console" />,
}))
vi.mock('@/features/controller/content', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/controller/content')>()
  return {
    CONTENT_AUTHORING_ROUTE: actual.CONTENT_AUTHORING_ROUTE,
    ContentAuthoringRoute: () => <div data-testid="stub-channel-content" />,
  }
})

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location">{location.pathname + location.search}</div>
}

function renderAt(role: StaffSurfaceRole, useMock: boolean, entry: string) {
  const routes = buildStaffRouteRegistry(useMock)
  const defaultPath = resolveDefaultStaffRoute(routes, role)?.path ?? '/login'
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <LocationProbe />
      <Routes>
        <Route path="/login" element={<div data-testid="login-sentinel" />} />
        <Route
          path="*"
          element={<StaffRouteTree routes={routes} role={role} defaultPath={defaultPath} />}
        />
      </Routes>
    </MemoryRouter>,
  )
}

describe('/staff/content on the real registry', () => {
  const readers: StaffSurfaceRole[] = ['controller', 'evaluator', 'planner']

  it.each(readers.flatMap(role => [[role, false], [role, true]] as const))(
    '%s reaches the content page (useMockData=%s)',
    async (role, useMock) => {
      renderAt(role, useMock, '/staff/content')
      expect(await screen.findByTestId('stub-channel-content')).toBeInTheDocument()
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/staff\/content$/)
      expect(screen.queryByTestId('login-sentinel')).not.toBeInTheDocument()
    },
  )

  it('keeps the run sheet\'s ?preview= link intact', async () => {
    renderAt('controller', false, '/staff/content?preview=abc-123')
    expect(await screen.findByTestId('stub-channel-content')).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent('/staff/content?preview=abc-123')
  })

  it('shows an org admin the not-allowed page instead', () => {
    renderAt('orgAdmin', false, '/staff/content')
    expect(screen.queryByTestId('stub-channel-content')).not.toBeInTheDocument()
    // Refused, not silently redirected: the COBRA not-allowed page, still at the typed URL.
    expect(screen.getByTestId('staff-not-allowed-page')).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/staff\/content$/)
    expect(screen.queryByTestId('login-sentinel')).not.toBeInTheDocument()
  })
})

/**
 * features/staff/staffRouteRegistry.landing.test.tsx
 * ---------------------------------------------------------------------------
 * The REAL registry table, built for a non-mock and a mock build, rendered through the REAL
 * `StaffRouteTree`. In both builds `/staff/evaluate` reaches the dashboard for an evaluator or a
 * controller and refuses a planner, and it is the evaluator's home page (#1127). Only the two
 * heavy surface roots are stubbed.
 */
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { describe, it, expect, vi } from 'vitest'
import { StaffRouteTree, resolveDefaultStaffRoute } from '@/features/app-shell'
import { buildStaffRouteRegistry } from './staffRouteRegistry'

vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@/features/controller', () => ({
  ControllerConsoleRoute: () => <div data-testid="stub-controller-console" />,
}))
vi.mock('@/features/evaluator', () => ({
  EvaluatorDashboardRoute: () => <div data-testid="stub-evaluator-dashboard" />,
}))

function LocationProbe() {
  return <div data-testid="pathname">{useLocation().pathname}</div>
}

type Role = 'evaluator' | 'controller' | 'planner'

function renderAt(role: Role, useMock: boolean, entry: string) {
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

describe('/staff/evaluate on the real registry', () => {
  // The surface roots load on demand (staffSurfaces.ts), so every positive check awaits.
  it.each([
    ['evaluator', false], ['controller', false], ['evaluator', true], ['controller', true],
  ] as const)('%s reaches the dashboard (mock build: %s)', async (role, useMock) => {
    renderAt(role, useMock, '/staff/evaluate')
    expect(await screen.findByTestId('stub-evaluator-dashboard')).toBeInTheDocument()
    expect(screen.getByTestId('pathname')).toHaveTextContent(/^\/staff\/evaluate$/)
  })

  it.each([false, true])('refuses a planner (mock build: %s)', async useMock => {
    renderAt('planner', useMock, '/staff/evaluate')
    // A registered path the role may not open shows the not-allowed page in place (DF-20).
    expect(await screen.findByTestId('staff-not-allowed-page')).toBeInTheDocument()
    expect(screen.queryByTestId('stub-evaluator-dashboard')).not.toBeInTheDocument()
  })

  it.each([false, true])('an unknown page takes an evaluator to their dashboard (mock: %s)', async useMock => {
    renderAt('evaluator', useMock, '/staff/nope')
    expect(await screen.findByTestId('stub-evaluator-dashboard')).toBeInTheDocument()
  })
})

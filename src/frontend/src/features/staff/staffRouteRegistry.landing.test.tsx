/**
 * features/staff/staffRouteRegistry.landing.test.tsx
 * ---------------------------------------------------------------------------
 * The REAL registry table, built for a non-mock and a mock build, rendered through the REAL
 * `StaffRouteTree`. Pins the evaluator-landing fix end to end: in a non-mock build a typed
 * `/staff/evaluate` (or a sub-path) must redirect to the console (no loop, no blank page); in a
 * mock build the dashboard is still reachable. Only the two heavy surface roots are stubbed.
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

function renderEvaluatorAt(useMock: boolean, entry: string) {
  const routes = buildStaffRouteRegistry(useMock)
  const defaultPath = resolveDefaultStaffRoute(routes, 'evaluator')?.path ?? '/login'
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <LocationProbe />
      <Routes>
        <Route path="/login" element={<div data-testid="login-sentinel" />} />
        <Route
          path="*"
          element={<StaffRouteTree routes={routes} role="evaluator" defaultPath={defaultPath} />}
        />
      </Routes>
    </MemoryRouter>,
  )
}

describe('evaluator landing on the real registry', () => {
  it.each(['/staff/evaluate', '/staff/evaluate/anything'])(
    'non-mock build: %s lands on the console',
    async entry => {
      renderEvaluatorAt(false, entry)
      expect(await screen.findByTestId('stub-controller-console')).toBeInTheDocument()
      expect(screen.getByTestId('pathname')).toHaveTextContent(/^\/staff\/console$/)
      expect(screen.queryByTestId('stub-evaluator-dashboard')).not.toBeInTheDocument()
      expect(screen.queryByTestId('login-sentinel')).not.toBeInTheDocument()
    },
  )

  it('mock build: /staff/evaluate still reaches the dashboard', async () => {
    renderEvaluatorAt(true, '/staff/evaluate')
    expect(await screen.findByTestId('stub-evaluator-dashboard')).toBeInTheDocument()
    expect(screen.getByTestId('pathname')).toHaveTextContent(/^\/staff\/evaluate$/)
  })

  it('mock build: a bare /staff/nope still goes to the console, not the dashboard', async () => {
    renderEvaluatorAt(true, '/staff/nope')
    expect(await screen.findByTestId('stub-controller-console')).toBeInTheDocument()
  })
})

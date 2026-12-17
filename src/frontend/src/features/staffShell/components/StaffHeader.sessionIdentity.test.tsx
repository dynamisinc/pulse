/**
 * StaffHeader.sessionIdentity.test.tsx
 * ---------------------------------------------------------------------------
 * The header's identity badge shows the SIGNED-IN person's role (never the Phase-1 mock's
 * "CONTROLLER · SIMCELL-1") for a controller, a lead controller, a planner and an evaluator
 * session, and keeps the mock only when there is no staff session (local mock development).
 * The role comes from the session through `useControllerIdentity()` -> `useStaffRoleCell()`.
 */
import type { ReactNode } from 'react'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { StaffHeader } from './StaffHeader'
import { useExerciseContext } from '@/core/exerciseContext'
import { resetStubSession, setStubSession } from '@/core/auth/rolePermissions.testUtils'

vi.mock('@/core/exerciseContext', async () => {
  const { withExerciseScope } = await import('@/core/exerciseContext/mockScope.testUtils')
  return withExerciseScope({ useExerciseContext: vi.fn() })
})
vi.mock('@/core/auth', () => ({ endSession: vi.fn() }))
vi.mock('@/core/auth/session', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/session')>()),
  useOptionalSession: (await import('@/core/auth/rolePermissions.testUtils')).stubbedSession,
}))
// #886: the person's own profile (name) for the badge and the account menu.
vi.mock('@/features/staffAccount/services/staffProfileService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/staffAccount/services/staffProfileService')>()),
  getStaffProfile: vi.fn(() => Promise.resolve({ displayName: 'Jane Doe', dynamisLinked: false })),
}))
vi.mock('@/features/staff/services/staffAssignmentsService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/staff/services/staffAssignmentsService')>()),
  getStaffAssignments: () => Promise.resolve([]),
  // #835: the badge reads the live org-admin flag; stub it so no real request runs in jsdom.
  getOrgScopeStatus: () => Promise.resolve(false),
}))

function renderHeader() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    )
  }
  return render(<StaffHeader surfaceName="Controller Console" />, { wrapper: Wrapper })
}

beforeEach(() => {
  resetStubSession()
  vi.mocked(useExerciseContext).mockReturnValue({
    exerciseId: 'ex-mock-0001',
    exerciseName: 'Bay Shield 2026',
    timeZone: 'UTC',
    status: 'active',
  })
})

describe('StaffHeader identity badge reads the signed-in session', () => {
  it.each([
    ['controller', false, 'CONTROLLER'],
    ['controller', true, 'LEAD CONTROLLER'],
    ['planner', false, 'PLANNER'],
    ['evaluator', false, 'EVALUATOR'],
    ['orgAdmin', false, 'ORG ADMIN'],
  ] as const)('%s (lead=%s) shows "%s" and never SIMCELL-1', (role, isLead, text) => {
    setStubSession({ role, isLead })
    renderHeader()
    const badge = screen.getByTestId('staff-header-identity-badge')
    expect(within(badge).getByText(text)).toBeInTheDocument()
    expect(screen.getByTestId('staff-header').textContent).not.toMatch(/SIMCELL/)
  })

  it('keeps the mock identity for the dev participant-world session', () => {
    setStubSession({ role: 'participant', isLead: false })
    renderHeader()
    expect(
      within(screen.getByTestId('staff-header-identity-badge')).getByText('CONTROLLER · SIMCELL-1'),
    ).toBeInTheDocument()
  })

  it('keeps the mock identity when there is no session (local mock development)', () => {
    setStubSession({ role: undefined })
    renderHeader()
    expect(
      within(screen.getByTestId('staff-header-identity-badge')).getByText('CONTROLLER · SIMCELL-1'),
    ).toBeInTheDocument()
  })

  it('shows the signed-in person\'s name beside the role once the profile loads (#886)', async () => {
    setStubSession({ role: 'planner', isLead: false })
    renderHeader()
    const badge = screen.getByTestId('staff-header-identity-badge')
    expect(await within(badge).findByText('PLANNER · Jane Doe')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Account menu for Jane Doe' })).toBeInTheDocument()
  })
})

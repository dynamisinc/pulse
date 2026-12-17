/**
 * features/staffShell/components/ExerciseIdentityBadge.orgScope.test.tsx
 * ---------------------------------------------------------------------------
 * #835: the header badge as the way in and out of an exercise for an org admin.
 *  - an ORG-SCOPE session shows "Organization" and is a menu with even ONE enrollment: the
 *    "Organization" row is active, an enrollment enters that exercise (switch, then reload);
 *  - with no enrollment at all it stays a static "Organization" badge;
 *  - inside an exercise, an org admin (live `GET /api/staff/org-scope`) gets "Back to
 *    organization", even with one enrollment; it POSTs `/api/staff/org-scope`, then reloads;
 *  - a refused return (403: no longer an org admin) shows plain copy and does not reload;
 *  - a non-org-admin with one enrollment keeps the static badge;
 *  - an org-scope session never asks the server whether it is an org admin.
 */
import type { ReactNode } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@mui/material/styles'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ExerciseScope } from '@/core/exerciseContext'
import type { Session } from '@/core/auth'
import { useOptionalSession } from '@/core/auth/session'
import {
  StaffAssignmentError,
  getOrgScopeStatus,
  getStaffAssignments,
  returnToOrgScope,
  setActiveExercise,
} from '@/features/staff/services/staffAssignmentsService'
import type { Enrollment } from '@/features/staff/types'
import { resetSetActiveExerciseForTests } from '@/features/staff/hooks/useSetActiveExercise'
import { ExerciseIdentityBadge } from './ExerciseIdentityBadge'

vi.mock('@/core/exerciseContext', async () => {
  const { withExerciseScope } = await import('@/core/exerciseContext/mockScope.testUtils')
  return withExerciseScope({
    useExerciseContext: vi.fn(),
    useExerciseScopeRefresh: () => vi.fn(),
  })
})

vi.mock('@/core/auth/session', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/auth/session')>()
  return { ...actual, useOptionalSession: vi.fn() }
})

vi.mock('@/features/staff/services/staffAssignmentsService', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/features/staff/services/staffAssignmentsService')>()
  return {
    ...actual,
    getStaffAssignments: vi.fn(),
    setActiveExercise: vi.fn(),
    getOrgScopeStatus: vi.fn(),
    returnToOrgScope: vi.fn(),
  }
})

const mockSession = vi.mocked(useOptionalSession)
const mockGetAssignments = vi.mocked(getStaffAssignments)
const mockSetActiveExercise = vi.mocked(setActiveExercise)
const mockGetOrgScopeStatus = vi.mocked(getOrgScopeStatus)
const mockReturnToOrgScope = vi.mocked(returnToOrgScope)

/** The host's exercise context: on UAT it resolves an exercise even for an org-scope session. */
const HOST_SCOPE: ExerciseScope = {
  exerciseId: 'ex-alpha',
  exerciseName: 'Alpha Exercise',
  timeZone: 'UTC',
  status: 'live',
}

const ALPHA: Enrollment = {
  exerciseId: 'ex-alpha',
  exerciseName: 'Alpha Exercise',
  role: 'planner',
  personId: 'person-1',
  isLead: false,
}

const ORG_SESSION = {
  scope: 'org',
  world: 'staff',
  role: 'orgAdmin',
  exerciseId: null,
} as unknown as Session

const EXERCISE_SESSION = {
  scope: 'exercise',
  world: 'staff',
  role: 'planner',
  exerciseId: 'ex-alpha',
} as unknown as Session

function renderBadge() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={cobraTheme}>{children}</ThemeProvider>
      </QueryClientProvider>
    )
  }
  return render(<ExerciseIdentityBadge role="PLANNER" cell="" />, { wrapper: Wrapper })
}

const originalLocation = window.location

function stubReload() {
  const assign = vi.fn()
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...originalLocation, assign },
  })
  return assign
}

afterEach(() => {
  resetSetActiveExerciseForTests()
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation })
})

beforeEach(() => {
  vi.mocked(useExerciseContext).mockReturnValue(HOST_SCOPE)
  mockGetAssignments.mockReset()
  mockSetActiveExercise.mockReset()
  mockGetOrgScopeStatus.mockReset()
  mockReturnToOrgScope.mockReset()
  mockGetAssignments.mockResolvedValue([ALPHA])
  mockGetOrgScopeStatus.mockResolvedValue(false)
})

describe('ExerciseIdentityBadge at org scope (#835)', () => {
  it('is a menu with one enrollment: Organization is active and the exercise can be entered', async () => {
    mockSession.mockReturnValue(ORG_SESSION)
    mockSetActiveExercise.mockResolvedValue(ALPHA)
    const assign = stubReload()
    const user = userEvent.setup()
    renderBadge()

    const trigger = await screen.findByRole('button', { name: /enter an exercise/i })
    expect(within(trigger).getByText('Organization')).toBeInTheDocument()
    await user.click(trigger)

    const orgRow = await screen.findByTestId('staff-header-org-scope-item')
    expect(orgRow).toHaveAttribute('aria-current', 'true')
    expect(within(orgRow).getByText('Active')).toBeInTheDocument()
    // The host's exercise context is NOT the active row at org scope.
    const alphaRow = screen.getByTestId('staff-header-exercise-item-ex-alpha')
    expect(alphaRow).not.toHaveAttribute('aria-current')

    await user.click(alphaRow)
    await waitFor(() => expect(mockSetActiveExercise).toHaveBeenCalledWith('ex-alpha'))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/staff'))
    expect(mockGetOrgScopeStatus).not.toHaveBeenCalled()
  })

  it('stays a static Organization badge with no enrollment', async () => {
    mockSession.mockReturnValue(ORG_SESSION)
    mockGetAssignments.mockResolvedValue([])
    renderBadge()

    await waitFor(() => expect(mockGetAssignments).toHaveBeenCalled())
    const badge = screen.getByTestId('staff-header-identity-badge')
    expect(badge.tagName).not.toBe('BUTTON')
    expect(within(badge).getByText('Organization')).toBeInTheDocument()
  })
})

describe('ExerciseIdentityBadge: Back to organization (#835)', () => {
  it('is offered to an org admin inside an exercise, and returns to org scope then reloads', async () => {
    mockSession.mockReturnValue(EXERCISE_SESSION)
    mockGetOrgScopeStatus.mockResolvedValue(true)
    mockReturnToOrgScope.mockResolvedValue(undefined)
    const assign = stubReload()
    const user = userEvent.setup()
    renderBadge()

    const trigger = await screen.findByRole('button', { name: /switch exercise/i })
    await user.click(trigger)
    await user.click(await screen.findByTestId('staff-header-return-to-org'))

    await waitFor(() => expect(mockReturnToOrgScope).toHaveBeenCalledTimes(1))
    expect(mockSetActiveExercise).not.toHaveBeenCalled()
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/staff'))
  })

  it('shows plain copy and does not reload when the server refuses (403)', async () => {
    mockSession.mockReturnValue(EXERCISE_SESSION)
    mockGetOrgScopeStatus.mockResolvedValue(true)
    mockReturnToOrgScope.mockRejectedValue(new StaffAssignmentError('no', { status: 403 }))
    const assign = stubReload()
    const user = userEvent.setup()
    renderBadge()

    await user.click(await screen.findByRole('button', { name: /switch exercise/i }))
    await user.click(await screen.findByTestId('staff-header-return-to-org'))

    const alert = await screen.findByTestId('staff-header-switch-error')
    expect(alert).toHaveTextContent(/no longer an org admin/i)
    expect(assign).not.toHaveBeenCalled()
  })

  it('keeps the static badge for a non-org-admin with one enrollment', async () => {
    mockSession.mockReturnValue(EXERCISE_SESSION)
    mockGetOrgScopeStatus.mockResolvedValue(false)
    renderBadge()

    await waitFor(() => expect(mockGetOrgScopeStatus).toHaveBeenCalled())
    await waitFor(() => expect(mockGetAssignments).toHaveBeenCalled())
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('staff-header-return-to-org')).not.toBeInTheDocument()
  })
})

/**
 * features/app-shell/routes.test.tsx
 * ---------------------------------------------------------------------------
 * Covers the route-table contribution (story 01, plus the login-04 route
 * wiring): the shape the orchestrator wires into `App.tsx`, the world-neutral
 * provider structure it establishes above `RoleAwareEntry`, the role-only
 * catch-all (typed path is ignored, COR-004), and the two real, pre-auth login
 * routes (`/login` -> `ParticipantSignInPage`, `/staff/login` ->
 * `StaffSignInPage`) that replaced the temporary `SignInFallback` placeholder.
 *
 * The core providers are mocked to pass-through so the async resolve isn't
 * exercised here (that is covered by the seams' own tests); the identity hooks
 * are mocked, and the two composed cross-story seams are injected as stubs
 * (IoC — see RoleAwareEntry.test.tsx). Both login pages resolve their exercise
 * context via `useQuery`, so this file wraps every render in a
 * `QueryClientProvider`; `@/core/services/api` is mocked so that resolution
 * never touches a real network call (never a live axios sink — the repo's own
 * worker-teardown footgun). `react-router-dom` is deliberately left UNMOCKED
 * here (unlike the login pages' own unit tests) — this file wants the real
 * `<Link to={STAFF_LOGIN_PATH}>` to actually navigate within the same
 * `createMemoryRouter`, proving the two routes are genuinely wired together.
 */
import type { ComponentType, ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { faSliders } from '@fortawesome/free-solid-svg-icons'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useSession, useRole } from '@/core/auth'
import type { Session } from '@/core/auth'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ExerciseScope } from '@/core/exerciseContext'
import { api } from '@/core/services/api'
import { createRoleAwareRoutes } from './routes'
import type { RoleAwareEntryProps } from './RoleAwareEntry'
import {
  GUEST_JOIN_PATH,
  JOIN_PATH,
  LOGIN_PATH,
  PARTICIPANT_FORGOT_PATH,
  PARTICIPANT_RESET_PATH,
  STAFF_FORGOT_PATH,
  STAFF_INVITE_PATH,
  STAFF_LOGIN_PATH,
  STAFF_ORG_LOGIN_PATH,
  STAFF_RESET_PATH,
  STAFF_SIGN_ON_PATH,
  STAFF_WORK_ACCOUNT_PATH,
} from './constants'

vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }))

vi.mock('@/core/auth', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/auth')>()
  return {
    ...actual,
    SessionProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
    useSession: vi.fn(),
    useRole: vi.fn(),
  }
})
vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  const { withExerciseScope } = await import('@/core/exerciseContext/mockScope.testUtils')
  return withExerciseScope({
    ...actual,
    ExerciseContextProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
    useExerciseContext: vi.fn(),
  })
})

const StubGuard: ComponentType<{ children: ReactNode }> = ({ children }) => (
  <div data-testid="participant-guard">{children}</div>
)

const SCOPE: ExerciseScope = {
  exerciseId: 'ex-mock-0001',
  exerciseName: 'Mock Exercise',
  timeZone: 'UTC',
  status: 'active',
}

const SESSION: Session = {
  exerciseId: 'ex-mock-0001',
  scope: 'exercise',
  personId: null,
  world: 'participant',
  isLead: false,
  accountId: 'acct-test',
  role: 'participant',
  actingHumanId: 'human-test',
  isReadOnly: false,
  expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
}

const SURFACES: RoleAwareEntryProps = {
  participantSurface: <div data-testid="participant-surface" />,
  // The staff route REGISTRY (stubbed): one deep-linkable controller surface.
  // Only staff sessions ever reach it — see the catch-all case below.
  staffRoutes: [
    {
      id: 'controller-console',
      path: '/staff/console',
      label: 'Controller Console',
      icon: faSliders,
      element: <div data-testid="staff-surface-controller" />,
      allowedRoles: ['controller'],
      isDefaultFor: ['controller'],
      group: 'conduct',
    },
  ],
  participantGuard: StubGuard,
}

function renderAt(initialEntry: string) {
  const router = createMemoryRouter(createRoleAwareRoutes(SURFACES), {
    initialEntries: [initialEntry],
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe('createRoleAwareRoutes', () => {
  it('replaces the flat routes with the login + join routes and a role-aware catch-all', () => {
    const routes = createRoleAwareRoutes(SURFACES)
    expect(routes.map(r => r.path)).toEqual([
      LOGIN_PATH,
      STAFF_LOGIN_PATH,
      STAFF_ORG_LOGIN_PATH, // #835
      STAFF_SIGN_ON_PATH, // opened from Cadence
      STAFF_WORK_ACCOUNT_PATH, // back from a work account
      STAFF_RESET_PATH, // #576
      STAFF_INVITE_PATH, // #575b
      STAFF_FORGOT_PATH, // #576
      PARTICIPANT_FORGOT_PATH, // #576
      PARTICIPANT_RESET_PATH, // #576
      `${GUEST_JOIN_PATH}/:token`, // easy-login 15
      GUEST_JOIN_PATH,
      '/check', // exercise-isolation 09
      `${JOIN_PATH}/:token`,
      JOIN_PATH,
      '*',
    ])
  })

  it('mounts RoleAwareEntry under the catch-all and routes on ROLE, not the typed path', () => {
    vi.mocked(useSession).mockReturnValue(SESSION)
    vi.mocked(useRole).mockReturnValue('participant')
    vi.mocked(useExerciseContext).mockReturnValue(SCOPE)

    // A participant typing a "staff" URL still lands on the participant surface.
    renderAt('/console')

    expect(screen.getByTestId('participant-guard')).toBeInTheDocument()
    expect(screen.getByTestId('participant-surface')).toBeInTheDocument()
    expect(screen.queryByTestId('staff-surface-controller')).not.toBeInTheDocument()
  })

  it('serves the real ParticipantSignInPage at /login — SignInFallback no longer renders', () => {
    renderAt(LOGIN_PATH)

    // The real page's form, present synchronously regardless of the
    // exercise-context lookup's outcome (ParticipantSignInPage.tsx AC5).
    // Easy-login 09: "Today's word" is now the default method, so that is the
    // form on screen (the Password form is one toggle away).
    expect(screen.getByLabelText('Sign-in name')).toBeInTheDocument()
    expect(screen.getByLabelText("Today's word")).toBeInTheDocument()
    // The deleted placeholder's own copy must never appear.
    expect(screen.queryByText(/sign-in required/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/your session could not be resolved/i)).not.toBeInTheDocument()
  })

  it('serves the real StaffSignInPage at /staff/login', async () => {
    renderAt(STAFF_LOGIN_PATH)

    expect(screen.getByRole('heading', { name: 'Staff sign-in' })).toBeInTheDocument()
    expect(await screen.findByTestId('staff-sign-in-form')).toBeInTheDocument()
  })

  it('serves the staff sign-in page at an org address (/o/{slug}) with the org pre-filled', () => {
    renderAt('/o/harbor-county')

    expect(screen.getByRole('heading', { name: 'Staff sign-in' })).toBeInTheDocument()
    expect(screen.getByTestId('staff-org-slug')).toHaveTextContent('harbor-county')
  })

  it('serves the invite page at /staff/invite', () => {
    // The token is read from the real window fragment, not the memory router.
    window.history.replaceState(null, '', `${STAFF_INVITE_PATH}#token=t`)
    renderAt(STAFF_INVITE_PATH)

    expect(screen.getByRole('heading', { name: 'Set up your Pulse account' })).toBeInTheDocument()
  })

  it('links from the participant sign-in page to the staff sign-in page (the one cross-world reference)', async () => {
    const user = userEvent.setup()
    renderAt(LOGIN_PATH)

    const staffLink = screen.getByRole('link', { name: /sign in here/i })
    expect(staffLink.tagName).toBe('A')

    await user.click(staffLink)

    expect(screen.getByRole('heading', { name: 'Staff sign-in' })).toBeInTheDocument()
  })

  it('serves the join page at /join/:token, pre-auth (easy-login 08), and exchanges the token', () => {
    vi.mocked(api.post).mockReturnValue(new Promise(() => undefined))

    renderAt(`${JOIN_PATH}/a-personal-link-token`)

    // The join page's live region, NOT the role-aware entry (no guard, no surface).
    expect(screen.getByRole('status')).toHaveTextContent('Signing you in…')
    expect(screen.queryByTestId('participant-guard')).not.toBeInTheDocument()
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(vi.mocked(api.post).mock.calls[0]?.[0]).toBe('/auth/join')
    expect(vi.mocked(api.post).mock.calls[0]?.[1]).toEqual({ token: 'a-personal-link-token' })
  })

  it('serves the join page at a bare /join with no exchange (the scrubbed address after a reload)', () => {
    renderAt(JOIN_PATH)

    expect(screen.getByRole('status')).toHaveTextContent(
      /tap your link again or scan your card.*today's word/i,
    )
    expect(screen.getByRole('link', { name: 'Continue' })).toHaveAttribute('href', '/')
    expect(screen.queryByTestId('participant-guard')).not.toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()
  })

  describe('"Continue" from a bare /join hands over to the role-aware entry (Gate-1 W-3)', () => {
    it('fails closed to /login when there is no session', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.mocked(useSession).mockImplementation(() => {
        throw new Error('useSession() outside a resolved provider (unresolved)')
      })
      vi.mocked(useRole).mockReturnValue('participant')
      vi.mocked(useExerciseContext).mockReturnValue(SCOPE)
      const user = userEvent.setup()
      renderAt(JOIN_PATH)

      await user.click(screen.getByRole('link', { name: 'Continue' }))

      // Landed on the sign-in page (Today's word is its default method, story 09), not on a
      // participant surface.
      expect(await screen.findByLabelText('Sign-in name')).toBeInTheDocument()
      expect(screen.queryByTestId('participant-guard')).not.toBeInTheDocument()
      consoleSpy.mockRestore()
    })

    it('lands a signed-in participant on their surface at /', async () => {
      vi.mocked(useSession).mockReturnValue(SESSION)
      vi.mocked(useRole).mockReturnValue('participant')
      vi.mocked(useExerciseContext).mockReturnValue(SCOPE)
      const user = userEvent.setup()
      renderAt(JOIN_PATH)

      await user.click(screen.getByRole('link', { name: 'Continue' }))

      expect(await screen.findByTestId('participant-surface')).toBeInTheDocument()
      expect(screen.queryByLabelText('Handle')).not.toBeInTheDocument()
    })
  })
})

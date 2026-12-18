/**
 * features/app-shell/orgScopeConsole.test.tsx
 * ---------------------------------------------------------------------------
 * #967: an org-scope staff session (`scope: 'org'`, `exerciseId: null`, `orgAdmin`) reaches the
 * org console, through the REAL route stack: `createRoleAwareRoutes` mounting the real
 * `ExerciseContextProvider > SessionProvider > RoleAwareEntry`, the real `STAFF_ROUTE_REGISTRY`
 * (People and Exercise Management, real header and badge), the real axios client, token store and
 * resolvers. Only the network is faked: a per-test adapter on `api.defaults.adapter` that answers
 * the way the server does (an org session's `/exercise-context` is a 404, because
 * `SessionAuthenticationMiddleware` leaves its scope unset).
 *
 * Why it exists: #857 and #898's tests MOCKED the exercise context, so none of them noticed that
 * the real provider failed closed for every org session ("Session unavailable"). Nothing here
 * mocks the context or the session.
 *
 * Covered:
 *  - an org session renders People and Exercise Management, with the org badge and no exercise
 *    clock or state; exercise-scoped paths show "Not allowed" and mount nothing of the exercise;
 *  - from org scope the badge enters an exercise (POST, then reload);
 *  - "Back to organization" from inside an exercise lands, after the reload, on a working org view;
 *  - fail-closed is unchanged: an exercise-scope session with an unresolvable context, a
 *    participant, an unreadable `/session`, and a session/provider scope mismatch.
 */
import type { ComponentType, ReactNode } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import axios, { type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearTokens, setTokens } from '@/core/auth'
import { api } from '@/core/services/api'
import { STAFF_ROUTE_REGISTRY } from '@/features/staff'
import { resetSetActiveExerciseForTests } from '@/features/staff/hooks/useSetActiveExercise'
import { createRoleAwareRoutes } from './routes'
import type { RoleAwareEntryProps } from './RoleAwareEntry'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))

const EXPIRES_AT = new Date(Date.now() + 60 * 60 * 1000).toISOString()

const ORG_SESSION = {
  exerciseId: null,
  personId: 'person-tom',
  world: 'staff',
  scope: 'org',
  isLead: false,
  accountId: 'acct-tom',
  role: 'orgAdmin',
  actingHumanId: 'human-tom',
  isReadOnly: false,
  expiresAt: EXPIRES_AT,
}

const PLANNER_SESSION = {
  ...ORG_SESSION,
  exerciseId: 'ex-0001',
  scope: 'exercise',
  role: 'planner',
}

const PARTICIPANT_SESSION = {
  ...ORG_SESSION,
  exerciseId: 'ex-0001',
  personId: null,
  world: 'participant',
  scope: 'exercise',
  role: 'participant',
  personaId: 'persona-1',
}

const SCOPE = {
  exerciseId: 'ex-0001',
  exerciseName: 'Coastal Surge',
  timeZone: 'America/New_York',
  status: 'live',
}

const ORG_EXERCISE = { exerciseId: 'ex-0001', name: 'Coastal Surge', status: 'build', canManage: true }

const ASSIGNMENT = { exerciseId: 'ex-0001', exerciseName: 'Coastal Surge (internal)', role: 'planner' }

const StubGuard: ComponentType<{ children: ReactNode }> = ({ children }) => (
  <div data-testid="participant-guard">{children}</div>
)

const SURFACES: RoleAwareEntryProps = {
  participantSurface: <div data-testid="participant-surface" />,
  staffRoutes: STAFF_ROUTE_REGISTRY,
  participantGuard: StubGuard,
}

type Handler = (config: InternalAxiosRequestConfig) => Promise<AxiosResponse>

function ok(
  config: InternalAxiosRequestConfig,
  data: unknown,
  status = 200,
): Promise<AxiosResponse> {
  return Promise.resolve({ data, status, statusText: 'OK', headers: {}, config })
}

function reject(config: InternalAxiosRequestConfig, status: number): Promise<never> {
  return Promise.reject(
    new axios.AxiosError(
      `Request failed with status code ${status}`,
      axios.AxiosError.ERR_BAD_REQUEST,
      config,
      undefined,
      { data: {}, status, statusText: 'Error', headers: new axios.AxiosHeaders(), config },
    ),
  )
}

/** The fake server: one handler per `METHOD url`; anything unlisted answers 404. */
let routes: Record<string, Handler>
const requests: string[] = []

/** An org-scope session, answered as the server answers it. */
function orgServer(): Record<string, Handler> {
  return {
    'get /exercise-context': config => reject(config, 404),
    'get /session': config => ok(config, ORG_SESSION),
    'get /staff/assignments': config => ok(config, [ASSIGNMENT]),
    'get /staff/me': config => ok(config, { displayName: 'Tom Bull', dynamisLinked: false }),
    'get /org/people': config => ok(config, { items: [], page: 1, pageSize: 25, total: 0 }),
    'get /org/exercises': config => ok(config, []),
    'post /staff/active-exercise': config => ok(config, ASSIGNMENT),
    'patch /org/exercises/ex-0001': config => ok(config, { ...ORG_EXERCISE, name: 'Coastal Surge II' }),
  }
}

/** An org admin inside an exercise as a planner (the #898 sign-in lands here). */
function plannerServer(): Record<string, Handler> {
  return {
    ...orgServer(),
    'get /exercise-context': config => ok(config, SCOPE),
    'get /session': config => ok(config, PLANNER_SESSION),
    'get /staff/org-scope': config => ok(config, { isOrgAdmin: true }),
    'post /staff/org-scope': config => ok(config, undefined, 204),
  }
}

let unmountApp: (() => void) | undefined

function renderApp(path: string) {
  const router = createMemoryRouter(createRoleAwareRoutes(SURFACES), { initialEntries: [path] })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  unmountApp = unmount
  return router
}

const originalAdapter = api.defaults.adapter
const originalLocation = window.location
let assignSpy: ReturnType<typeof vi.fn>

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  clearTokens()
  // A signed-in tab: the bearer pair is stored (the server decides what it is worth).
  setTokens({ token: 'access-1', refreshToken: 'refresh-1' })
  requests.length = 0
  resetSetActiveExerciseForTests()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  assignSpy = vi.fn()
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...originalLocation, assign: assignSpy },
  })
  routes = orgServer()
  api.defaults.adapter = config => {
    const key = `${config.method ?? 'get'} ${config.url ?? ''}`
    requests.push(key)
    const handler = routes[key]
    return handler ? handler(config) : reject(config, 404)
  }
})

afterEach(() => {
  unmountApp?.()
  unmountApp = undefined
  api.defaults.adapter = originalAdapter
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation })
  vi.restoreAllMocks()
  clearTokens()
})

/** The org header: the "Organization" badge, no scenario clock, no exercise state pill. */
async function expectOrgHeader() {
  const header = await screen.findByTestId('staff-header')
  expect(within(header).getAllByText('Organization').length).toBeGreaterThan(0)
  expect(within(header).queryByTestId('staff-header-scenario-clock')).not.toBeInTheDocument()
  expect(within(header).queryByTestId('staff-header-state-pill')).not.toBeInTheDocument()
  expect(screen.queryByTestId('exercise-scope-unavailable')).not.toBeInTheDocument()
  return header
}

describe('org-scope staff console (#967), real provider and resolvers', () => {
  it('renders People for an org-scope session', async () => {
    const router = renderApp('/staff/people')

    expect(await screen.findByRole('heading', { name: /people directory/i })).toBeInTheDocument()
    await expectOrgHeader()
    // The org directory read answered and rendered; the console stayed on People.
    expect(await screen.findByTestId('org-people-empty')).toBeInTheDocument()
    expect(requests).toContain('get /org/people')
    expect(router.state.location.pathname).toBe('/staff/people')
  })

  it('lands on Exercise Management (the org home) from the root', async () => {
    const router = renderApp('/')

    expect(await screen.findByRole('heading', { name: /exercise management/i })).toBeInTheDocument()
    await expectOrgHeader()
    expect(await screen.findByTestId('org-exercises-empty')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/staff/exercises')
  })

  it('renames an exercise from Exercise Management at org scope (no active exercise to refresh)', async () => {
    routes = { ...orgServer(), 'get /org/exercises': config => ok(config, [ORG_EXERCISE]) }
    const user = userEvent.setup()
    const router = renderApp('/staff/exercises')

    await user.click(await screen.findByRole('button', { name: 'Rename Coastal Surge' }))
    const dialog = await screen.findByRole('dialog')
    const field = within(dialog).getByRole('textbox')
    await user.clear(field)
    await user.type(field, 'Coastal Surge II')
    await user.click(within(dialog).getByRole('button', { name: /^rename$|save/i }))

    await waitFor(() => expect(requests).toContain('patch /org/exercises/ex-0001'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // Still on the working org view; nothing re-read an exercise scope.
    await expectOrgHeader()
    expect(router.state.location.pathname).toBe('/staff/exercises')
    expect(requests.filter(r => r === 'get /exercise-context')).toHaveLength(1)
  })

  it('keeps exercise-scoped pages unreachable: "Not allowed", and no exercise is ever read', async () => {
    renderApp('/staff/console')

    expect(await screen.findByText(/you need the controller, evaluator or planner role/i))
      .toBeInTheDocument()
    expect(screen.queryByTestId('staff-header')).not.toBeInTheDocument()
    // Only the two scope reads: nothing of an exercise was fetched.
    expect(requests.every(r => ['get /exercise-context', 'get /session'].includes(r))).toBe(true)
  })

  it('enters an exercise from the org badge: POST, then reload into the staff root', async () => {
    const user = userEvent.setup()
    renderApp('/staff/people')
    await expectOrgHeader()

    await user.click(await screen.findByRole('button', { name: /enter an exercise/i }))
    await user.click(await screen.findByRole('menuitem', { name: /coastal surge \(internal\)/i }))

    await waitFor(() => expect(requests).toContain('post /staff/active-exercise'))
    await waitFor(() => expect(assignSpy).toHaveBeenCalledWith('/staff'))
  })

  it('"Back to organization" lands, after the reload, on a working org view', async () => {
    routes = plannerServer()
    const user = userEvent.setup()
    renderApp('/staff/exercises')

    // Inside the exercise: the scenario clock is there, and so is the way back.
    expect(await screen.findByTestId('staff-header-scenario-clock')).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /switch exercise/i }))
    await user.click(await screen.findByTestId('staff-header-return-to-org'))
    await waitFor(() => expect(requests).toContain('post /staff/org-scope'))
    await waitFor(() => expect(assignSpy).toHaveBeenCalledWith('/staff'))

    // The reload: the server now answers as it does for the org-scope session.
    unmountApp?.()
    resetSetActiveExerciseForTests()
    routes = orgServer()
    const router = renderApp('/staff')

    expect(await screen.findByRole('heading', { name: /exercise management/i })).toBeInTheDocument()
    await expectOrgHeader()
    expect(router.state.location.pathname).toBe('/staff/exercises')
  })
})

describe('fail-closed is unchanged (#967)', () => {
  it('an exercise-scope staff session whose context cannot be resolved still fails closed', async () => {
    routes = { ...plannerServer(), 'get /exercise-context': config => reject(config, 404) }
    renderApp('/staff/exercises')

    const notice = await screen.findByTestId('exercise-scope-unavailable')
    expect(notice).toHaveTextContent(/session unavailable/i)
    expect(screen.queryByTestId('staff-header')).not.toBeInTheDocument()
  })

  it('a participant whose context cannot be resolved still fails closed', async () => {
    routes = {
      'get /exercise-context': config => reject(config, 404),
      'get /session': config => ok(config, PARTICIPANT_SESSION),
    }
    renderApp('/')

    expect(await screen.findByTestId('exercise-scope-unavailable')).toBeInTheDocument()
    expect(screen.queryByTestId('participant-surface')).not.toBeInTheDocument()
  })

  it('a participant with a resolved context is unaffected', async () => {
    routes = {
      'get /exercise-context': config => ok(config, SCOPE),
      'get /session': config => ok(config, PARTICIPANT_SESSION),
    }
    renderApp('/staff/people')

    // Location-blind as ever: the participant surface, whatever the path.
    expect(await screen.findByTestId('participant-surface')).toBeInTheDocument()
    expect(screen.queryByTestId('staff-header')).not.toBeInTheDocument()
  })

  it('a 404 with an unreadable /session fails closed', async () => {
    routes = { ...orgServer(), 'get /session': config => reject(config, 500) }
    renderApp('/staff/people')

    expect(await screen.findByTestId('exercise-scope-unavailable')).toBeInTheDocument()
    expect(screen.queryByTestId('staff-header')).not.toBeInTheDocument()
  })

  it('an org session served an exercise scope (a host scope) fails closed to sign-in', async () => {
    routes = { ...orgServer(), 'get /exercise-context': config => ok(config, SCOPE) }
    const router = renderApp('/staff/people')

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
    expect(screen.queryByTestId('staff-header')).not.toBeInTheDocument()
  })
})

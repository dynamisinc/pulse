/**
 * core/exerciseContext/exerciseContext.orgScope.test.tsx
 * ---------------------------------------------------------------------------
 * #967: the provider's `org` state, with the REAL resolvers (`resolveExerciseContext`,
 * `resolveSession`) over a fake network. See the module header's ORG SCOPE section.
 *  - a 404 plus an org-scope `/session` mounts the children with NO exercise scope:
 *    `useResolvedScope()` is `{ kind: 'org' }`, `useExerciseContext()` still throws,
 *    `useOptionalExerciseContext()` is undefined and there is no refresh;
 *  - only a 404 qualifies: a 403 with an org session keeps the closed door;
 *  - a 404 with an exercise-scope session keeps the closed door;
 *  - a REFRESH that gets a 404 fails closed even for an org session (it never enters `org`).
 */
import { render, screen, waitFor } from '@testing-library/react'
import { act, useLayoutEffect } from 'react'
import axios, { type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../services/api'
import { clearTokens, setTokens } from '../auth/tokenStore'
import {
  ExerciseContextProvider,
  useExerciseContext,
  useExerciseScopeRefresh,
  useOptionalExerciseContext,
  useOptionalExerciseScopeRefresh,
  useResolvedScope,
  type ExerciseScopeRefresh,
} from './exerciseContext'

vi.mock('../config/mockData', () => ({ USE_MOCK_DATA: false }))

const EXPIRES_AT = new Date(Date.now() + 60 * 60 * 1000).toISOString()

const ORG_SESSION = {
  exerciseId: null,
  personId: 'person-1',
  world: 'staff',
  scope: 'org',
  isLead: false,
  accountId: 'acct-1',
  role: 'orgAdmin',
  actingHumanId: 'human-1',
  isReadOnly: false,
  expiresAt: EXPIRES_AT,
}

const PLANNER_SESSION = { ...ORG_SESSION, exerciseId: 'ex-1', scope: 'exercise', role: 'planner' }

const SCOPE = { exerciseId: 'ex-1', exerciseName: 'Coastal', timeZone: 'UTC', status: 'live' }

type Handler = (config: InternalAxiosRequestConfig) => Promise<AxiosResponse>

function ok(config: InternalAxiosRequestConfig, data: unknown): Promise<AxiosResponse> {
  return Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config })
}

function reject(config: InternalAxiosRequestConfig, status: number): Promise<never> {
  return Promise.reject(
    new axios.AxiosError('failed', axios.AxiosError.ERR_BAD_REQUEST, config, undefined,
      { data: {}, status, statusText: 'Error', headers: new axios.AxiosHeaders(), config }),
  )
}

let exerciseContext: Handler
let session: Handler
const originalAdapter = api.defaults.adapter

/** Reports what each hook gives a child of the provider. */
function Probe() {
  const resolved = useResolvedScope()
  const optional = useOptionalExerciseContext()
  const optionalRefresh = useOptionalExerciseScopeRefresh()
  let strict = 'ok'
  try {
    // Deliberately probing the throw.
    useExerciseContext()
  } catch {
    strict = 'throws'
  }
  return (
    <div data-testid="probe">
      {`kind=${resolved.kind} optional=${optional === undefined ? 'none' : optional.exerciseId} ` +
        `strict=${strict} refresh=${optionalRefresh === undefined ? 'none' : 'yes'}`}
    </div>
  )
}

/** Exposes the strict refresh so a test can run one from inside a resolved exercise. */
const grabbed: { refresh?: ExerciseScopeRefresh } = {}
function RefreshGrabber() {
  const refresh = useExerciseScopeRefresh()
  // A layout effect: a passive one can still be pending when findByTestId resolves.
  useLayoutEffect(() => {
    grabbed.refresh = refresh
  }, [refresh])
  return null
}

beforeEach(() => {
  clearTokens()
  setTokens({ token: 'access-1', refreshToken: 'refresh-1' })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  exerciseContext = config => reject(config, 404)
  session = config => ok(config, ORG_SESSION)
  grabbed.refresh = undefined
  api.defaults.adapter = config => {
    if (config.url === '/exercise-context') return exerciseContext(config)
    if (config.url === '/session') return session(config)
    return reject(config, 404)
  }
})

afterEach(() => {
  api.defaults.adapter = originalAdapter
  vi.restoreAllMocks()
  clearTokens()
})

describe('ExerciseContextProvider org scope (#967)', () => {
  it('mounts children with no exercise scope for a 404 plus an org-scope session', async () => {
    render(<ExerciseContextProvider><Probe /></ExerciseContextProvider>)

    expect(await screen.findByTestId('probe'))
      .toHaveTextContent('kind=org optional=none strict=throws refresh=none')
    expect(screen.queryByTestId('exercise-scope-unavailable')).not.toBeInTheDocument()
  })

  it('keeps the closed door for a non-404 answer, even with an org session', async () => {
    exerciseContext = config => reject(config, 403)
    render(<ExerciseContextProvider><Probe /></ExerciseContextProvider>)

    expect(await screen.findByTestId('exercise-scope-unavailable')).toBeInTheDocument()
    expect(screen.queryByTestId('probe')).not.toBeInTheDocument()
  })

  it('keeps the closed door for a 404 with an exercise-scope session', async () => {
    session = config => ok(config, PLANNER_SESSION)
    render(<ExerciseContextProvider><Probe /></ExerciseContextProvider>)

    expect(await screen.findByTestId('exercise-scope-unavailable')).toBeInTheDocument()
    expect(screen.queryByTestId('probe')).not.toBeInTheDocument()
  })

  it('serves the exercise as before when the context resolves', async () => {
    exerciseContext = config => ok(config, SCOPE)
    render(<ExerciseContextProvider><Probe /></ExerciseContextProvider>)

    expect(await screen.findByTestId('probe'))
      .toHaveTextContent('kind=exercise optional=ex-1 strict=ok refresh=yes')
  })

  it('a refresh that gets a 404 fails closed and never enters the org state', async () => {
    exerciseContext = config => ok(config, SCOPE)
    render(
      <ExerciseContextProvider>
        <RefreshGrabber />
        <Probe />
      </ExerciseContextProvider>,
    )
    await screen.findByTestId('probe')
    // Captured in an effect, which can run after the probe is on screen (a loaded machine).
    await waitFor(() => expect(grabbed.refresh).toBeDefined())

    // The server now answers 404 and calls the session org scope; a refresh must not follow it.
    exerciseContext = config => reject(config, 404)
    await act(async () => {
      await expect(grabbed.refresh?.()).rejects.toBeDefined()
    })

    await waitFor(() => expect(screen.getByTestId('exercise-scope-unavailable')).toBeInTheDocument())
    expect(screen.queryByTestId('probe')).not.toBeInTheDocument()
  })

  it('useResolvedScope() throws outside a provider (no default scope)', () => {
    expect(() => render(<Probe />)).toThrow(/useResolvedScope\(\) must be called within/)
  })
})

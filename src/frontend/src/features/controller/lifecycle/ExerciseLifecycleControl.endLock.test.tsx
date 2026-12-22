/**
 * features/controller/lifecycle/ExerciseLifecycleControl.endLock.test.tsx
 * ---------------------------------------------------------------------------
 * #941 (JD-16) -- End is turned off for a protected exercise. The SERVER decides (its
 * `Lifecycle:EndLockedExerciseIds` setting): it drops `completed` from `allowedTransitions`, sends
 * `endLocked: true`, and refuses a direct End with "End is turned off for this exercise." This file
 * checks the console's half against a small fake of those endpoints (`USE_MOCK_DATA` off):
 *
 *   - AC 1: a locked exercise shows End LOCKED -- a disabled button with its reason as text -- and
 *     nothing opens the End dialog or sends a request;
 *   - AC 2: an unlocked exercise keeps End exactly as today (the dialog opens);
 *   - the lock is only shown where End would otherwise be (live / paused), and an older server
 *     that sends no `endLocked` reads as unlocked.
 *
 * The full End flow (type-to-confirm, pill follows) stays in
 * `ExerciseLifecycleControl.live.test.tsx`.
 */
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { api } from '@/core/services/api'
import { renderControl, resetLifecycleMock, scopeResolved } from './lifecycle.testUtils'

vi.mock('@/core/config/mockData', () => ({
  USE_MOCK_DATA: false,
  warnIfMockDataActive: () => undefined,
}))

// The control gates on the signed-in session's role (a staff session, from the session kit).
vi.mock('@/core/auth/sessionResolver', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/sessionResolver')>()),
  resolveSession: (await import('./lifecycle.sessionKit.testUtils')).resolveSession,
}))

const LIFECYCLE_PATH = '/staff/exercise-lifecycle'
const LOCKED_REASON = 'End is turned off for this exercise.'

/** The backend's table (`ExerciseLifecycleStates.Allowed`). */
const MACHINE: Record<string, readonly string[]> = {
  build: ['staged'],
  staged: ['live'],
  live: ['paused', 'completed'],
  paused: ['live', 'completed'],
  completed: ['archived'],
  archived: [],
}

let serverState = 'live'
/** The server's setting for this exercise; `undefined` = an older server that sends no field. */
let endLocked: boolean | undefined = true

/** The lifecycle body as the server builds it: a locked exercise is never offered `completed`. */
function lifecycleBody(): unknown {
  const allowed = (MACHINE[serverState] ?? []).filter(to => !(endLocked === true && to === 'completed'))
  return {
    exerciseId: 'ex-live-0001',
    state: serverState,
    storedStatus: serverState,
    allowedTransitions: allowed,
    behaviour: {},
    ...(endLocked === undefined ? {} : { endLocked }),
  }
}

let postSpy: MockInstance<typeof api.post>

beforeEach(() => {
  serverState = 'live'
  endLocked = true

  vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
    if (url === '/exercise-context') {
      return {
        data: {
          exerciseId: 'ex-live-0001',
          exerciseName: 'Harbor Town',
          timeZone: 'America/New_York',
          status: serverState,
        },
      }
    }
    if (url === '/staff/assignments') {
      return {
        data: [
          { exerciseId: 'ex-live-0001', exerciseName: 'Coastal Surge (live)', role: 'controller', personId: 'p-1', isLead: true },
        ],
      }
    }
    if (url === LIFECYCLE_PATH) return { data: lifecycleBody() }
    throw new Error(`unexpected GET ${url}`)
  })

  postSpy = vi.spyOn(api, 'post').mockImplementation(async (url: string) => {
    throw new Error(`unexpected POST ${url}`)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  resetLifecycleMock()
})

describe('ExerciseLifecycleControl -- End turned off for this exercise (#941)', () => {
  it.each(['live', 'paused'])(
    'AC 1: a locked %s exercise shows End locked, with its reason as text, and no End to press',
    async state => {
      serverState = state
      renderControl({ withHeader: true })
      await scopeResolved()

      const locked = await screen.findByTestId('lifecycle-end-locked')
      expect(locked).toBeDisabled()
      expect(locked).toHaveTextContent('End exercise')
      expect(screen.getByTestId('lifecycle-end-locked-reason')).toHaveTextContent(LOCKED_REASON)
      // The reason is the button's description, not only text beside it.
      expect(locked).toHaveAccessibleDescription(LOCKED_REASON)
      // The ordinary End trigger is not there at all.
      expect(screen.queryByTestId('lifecycle-end')).not.toBeInTheDocument()
    },
  )

  it('AC 1: pressing the locked End opens no dialog and sends nothing', async () => {
    const user = userEvent.setup()
    renderControl({ withHeader: true })
    await scopeResolved()

    const locked = await screen.findByTestId('lifecycle-end-locked')
    await user.click(locked).catch(() => undefined) // a disabled button may refuse pointer events

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(postSpy).not.toHaveBeenCalled()
  })

  it('AC 2: an exercise that is not locked keeps End as today -- it opens the confirm dialog', async () => {
    endLocked = false
    const user = userEvent.setup()
    renderControl({ withHeader: true })
    await scopeResolved()

    await user.click(await screen.findByRole('button', { name: /end exercise/i }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('Type END to confirm')).toBeInTheDocument()
    expect(screen.queryByTestId('lifecycle-end-locked')).not.toBeInTheDocument()
    expect(screen.queryByText(LOCKED_REASON)).not.toBeInTheDocument()
  })

  it('an older server that sends no endLocked field reads as unlocked', async () => {
    endLocked = undefined
    renderControl({ withHeader: true })
    await scopeResolved()

    expect(await screen.findByTestId('lifecycle-end')).toBeInTheDocument()
    expect(screen.queryByTestId('lifecycle-end-locked')).not.toBeInTheDocument()
  })

  it('a locked STAGED exercise still offers Start, and shows no locked End before the exercise is live', async () => {
    serverState = 'staged'
    renderControl({ withHeader: true })
    await scopeResolved()

    expect(await screen.findByRole('button', { name: /start exercise/i })).toBeInTheDocument()
    expect(screen.queryByTestId('lifecycle-end-locked')).not.toBeInTheDocument()
  })

  it.each(['build', 'completed', 'archived'])(
    'a locked %s exercise shows nothing at all (End would not be offered there anyway)',
    async state => {
      serverState = state
      renderControl({ withHeader: true })
      await scopeResolved()
      // Wait for the lifecycle read to settle before asserting absence.
      await vi.waitFor(() =>
        expect(api.get).toHaveBeenCalledWith(LIFECYCLE_PATH, expect.anything()))

      expect(screen.queryByTestId('lifecycle-end-locked')).not.toBeInTheDocument()
      expect(screen.queryByTestId('exercise-lifecycle-control')).not.toBeInTheDocument()
    },
  )
})

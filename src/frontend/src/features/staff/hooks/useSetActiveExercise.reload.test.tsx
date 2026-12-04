/**
 * features/staff/hooks/useSetActiveExercise.reload.test.tsx
 * ---------------------------------------------------------------------------
 * #856: a staff exercise switch RELOADS the console instead of keeping in-memory state correct
 * across a live switch. Asserted with `window.location.assign` stubbed and the hub connection's
 * `beginExerciseSwitch` / `endExerciseSwitch` / `start` spied, in one ordered log:
 *  - the hub is stopped for the switch (`beginExerciseSwitch`) BEFORE the POST is sent;
 *  - a successful switch reloads into the staff root (`/staff`), and does not restart the hub;
 *  - a DEFINITE refusal (4xx) ends the switch guard, restarts the hub on the current scope, does
 *    NOT reload, and the error still surfaces;
 *  - an AMBIGUOUS failure (5xx, or no answer at all, or a 408) sets the one-shot "unconfirmed"
 *    flag and reloads, so boot re-reads the server's truth;
 *  - there is no client-side timeout: a POST that never settles leaves the mutation pending and
 *    neither reloads nor restarts anything, however long it takes; the shared axios client has
 *    no default timeout either;
 *  - two switch hooks (the header badge and `ExerciseSwitcher` each own one) are serialized: the
 *    second POST is not sent until the first has settled.
 */
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { realtimeConnection } from '@/core/realtime/connection'
import { STAFF_ROOT_PATH } from '@/features/app-shell/staffRouting'
import { setActiveExercise, StaffAssignmentError } from '../services/staffAssignmentsService'
import {
  consumeSwitchUnconfirmedFlag,
  SWITCH_UNCONFIRMED_FLAG,
  useSetActiveExercise,
} from './useSetActiveExercise'

vi.mock('../services/staffAssignmentsService', async importOriginal => {
  const actual = await importOriginal<typeof import('../services/staffAssignmentsService')>()
  return { ...actual, setActiveExercise: vi.fn() }
})

const mockSwitch = vi.mocked(setActiveExercise)

const enrollment = {
  exerciseId: 'ex-b',
  exerciseName: 'ex-b',
  role: 'controller' as const,
  personId: 'p',
  isLead: false,
}

/** One QueryClient for the whole test, so two hook instances share the mutation cache. */
let client: QueryClient
function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

let log: string[]
const originalLocation = window.location

beforeEach(() => {
  log = []
  window.sessionStorage.clear()
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  vi.restoreAllMocks()
  mockSwitch.mockReset()
  vi.spyOn(realtimeConnection, 'beginExerciseSwitch').mockImplementation(() => {
    log.push('begin')
    return Promise.resolve()
  })
  vi.spyOn(realtimeConnection, 'endExerciseSwitch').mockImplementation(() => {
    log.push('end')
  })
  vi.spyOn(realtimeConnection, 'start').mockImplementation(() => {
    log.push('start')
    return Promise.resolve()
  })
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      ...originalLocation,
      assign: (url: string) => {
        log.push(`reload:${url}`)
      },
    },
  })
})

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation })
  window.sessionStorage.clear()
})

async function switchTo() {
  const { result } = renderHook(() => useSetActiveExercise(), { wrapper })
  let outcome: unknown
  await act(async () => {
    try {
      outcome = await result.current.mutateAsync('ex-b')
    } catch (error) {
      outcome = error
    }
  })
  return { result, outcome }
}

describe('useSetActiveExercise - a switch reloads the console (#856)', () => {
  it('stops the hub before the POST, then reloads into the staff root on success', async () => {
    mockSwitch.mockImplementation(() => {
      log.push('post')
      return Promise.resolve(enrollment)
    })

    const { outcome } = await switchTo()

    expect(log).toEqual(['begin', 'post', `reload:${STAFF_ROOT_PATH}`])
    expect(outcome).toEqual(enrollment)
    expect(window.sessionStorage.getItem(SWITCH_UNCONFIRMED_FLAG)).toBeNull()
  })

  it('a definite refusal (4xx) ends the guard, restarts the hub, does not reload, and surfaces the error', async () => {
    const refusal = new StaffAssignmentError('conflict', { status: 409 })
    mockSwitch.mockImplementation(() => {
      log.push('post')
      return Promise.reject(refusal)
    })

    const { outcome, result } = await switchTo()

    expect(log).toEqual(['begin', 'post', 'end', 'start'])
    expect(outcome).toBe(refusal)
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(window.sessionStorage.getItem(SWITCH_UNCONFIRMED_FLAG)).toBeNull()
  })

  it.each([
    ['a 503', { status: 503 }],
    ['a network error (no status)', {}],
    ['a 408 timeout', { status: 408 }],
  ])('an ambiguous failure (%s) flags the notice once and reloads', async (_name, init) => {
    const failure = new StaffAssignmentError('boom', init)
    mockSwitch.mockImplementation(() => {
      log.push('post')
      return Promise.reject(failure)
    })

    const { outcome } = await switchTo()

    expect(log).toEqual(['begin', 'post', `reload:${STAFF_ROOT_PATH}`])
    expect(outcome).toBe(failure)
    // The one-shot flag survives the reload and is consumed exactly once.
    expect(consumeSwitchUnconfirmedFlag()).toBe(true)
    expect(consumeSwitchUnconfirmedFlag()).toBe(false)
  })

  it('an unavailable sessionStorage does not stop the reload', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage disabled')
    })
    mockSwitch.mockImplementation(() => {
      log.push('post')
      return Promise.reject(new StaffAssignmentError('boom', { status: 502 }))
    })

    await switchTo()

    expect(log).toEqual(['begin', 'post', `reload:${STAFF_ROOT_PATH}`])
  })

  it('has no client-side timeout: a POST that never settles stays pending, nothing reloads', async () => {
    vi.useFakeTimers()
    try {
      mockSwitch.mockImplementation(() => {
        log.push('post')
        return new Promise(() => {})
      })
      const { result } = renderHook(() => useSetActiveExercise(), { wrapper })

      await act(async () => {
        void result.current.mutateAsync('ex-b')
        await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
      })

      expect(log).toEqual(['begin', 'post'])
      expect(result.current.isPending).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('the shared axios client has no default timeout either', () => {
    expect(api.defaults.timeout ?? 0).toBe(0)
  })
})

describe('useSetActiveExercise - two switch hooks never overlap', () => {
  it('the second POST is not sent until the first has settled', async () => {
    let settleFirst: (error: Error) => void = () => {}
    mockSwitch
      .mockImplementationOnce(id => {
        log.push(`post:${id}`)
        return new Promise((_resolve, reject) => {
          settleFirst = reject
        })
      })
      .mockImplementationOnce(id => {
        log.push(`post:${id}`)
        return Promise.resolve(enrollment)
      })
    const badge = renderHook(() => useSetActiveExercise(), { wrapper })
    const switcher = renderHook(() => useSetActiveExercise(), { wrapper })

    let first: Promise<unknown> = Promise.resolve()
    let second: Promise<unknown> = Promise.resolve()
    await act(async () => {
      first = badge.result.current.mutateAsync('ex-b').catch(() => 'refused')
      second = switcher.result.current.mutateAsync('ex-c')
      await Promise.resolve()
    })
    expect(mockSwitch).toHaveBeenCalledTimes(1) // the second hook's POST is queued behind the first
    expect(log).toEqual(['begin', 'post:ex-b'])

    await act(async () => {
      settleFirst(new StaffAssignmentError('conflict', { status: 409 }))
      await Promise.all([first, second])
    })

    expect(mockSwitch).toHaveBeenCalledTimes(2)
    expect(log).toEqual([
      'begin',
      'post:ex-b',
      'end',
      'start',
      'begin',
      'post:ex-c',
      `reload:${STAFF_ROOT_PATH}`,
    ])
  })
})

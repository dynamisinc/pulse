/**
 * features/staff/hooks/useSetActiveExercise.reload.test.tsx
 * ---------------------------------------------------------------------------
 * #856: a staff exercise switch RELOADS the console instead of keeping in-memory state correct
 * across a live switch. Asserted with `window.location.assign` stubbed and the hub connection's
 * `beginExerciseSwitch` / `endExerciseSwitch` / `start` spied, in one ordered log:
 *  - the hub is stopped for the switch (`beginExerciseSwitch`) BEFORE the POST is sent;
 *  - a successful switch reloads into the staff root (`/staff`) and the mutation NEVER settles
 *    (so a queued second switch is never released to POST from the dying page);
 *  - a DEFINITE refusal (4xx) ends the guard (which announces a stop, so consumers re-attach
 *    themselves: no bare `start()` from the hook), does NOT reload, and the error surfaces;
 *  - an AMBIGUOUS failure (5xx, no answer, 408) sets the one-shot "unconfirmed" flag, reloads and
 *    never settles;
 *  - success-then-B and ambiguous-then-B each POST exactly once;
 *  - there is no client-side timeout: a POST that never settles leaves the mutation pending, and
 *    blocks later switches until the page is reloaded manually (accepted, #866); the shared axios
 *    client has no default timeout either;
 *  - a session that ends mid-switch (sign-out) makes the settling POST do nothing: no reload, no
 *    flag; and the session reset clears the flag;
 *  - two switch hooks (the header badge and `ExerciseSwitcher` each own one) are serialized.
 */
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runSessionResets } from '@/core/auth/sessionReset'
import { api } from '@/core/services/api'
import { realtimeConnection } from '@/core/realtime/connection'
import { STAFF_ROOT_PATH } from '@/features/app-shell/staffRouting'
import { setActiveExercise, StaffAssignmentError } from '../services/staffAssignmentsService'
import {
  consumeSwitchUnconfirmedFlag,
  RELOAD_FAILED_MESSAGE,
  RELOAD_FALLBACK_MS,
  resetSetActiveExerciseForTests,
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
  resetSetActiveExerciseForTests()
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
  vi.spyOn(realtimeConnection, 'stop').mockResolvedValue()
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

/** Starts a switch to `exerciseId` and tracks whether the mutation promise ever settled. */
function startSwitch(
  hook: { result: { current: ReturnType<typeof useSetActiveExercise> } },
  exerciseId = 'ex-b',
) {
  const state = { settled: false, outcome: undefined as unknown }
  hook.result.current.mutateAsync(exerciseId).then(
    value => {
      state.settled = true
      state.outcome = value
    },
    (error: unknown) => {
      state.settled = true
      state.outcome = error
    },
  )
  return state
}

async function settleMicrotasks() {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
  })
}

describe('useSetActiveExercise - a switch reloads the console (#856)', () => {
  it('stops the hub before the POST, reloads into the staff root, and never settles', async () => {
    mockSwitch.mockImplementation(() => {
      log.push('post')
      return Promise.resolve(enrollment)
    })
    const hook = renderHook(() => useSetActiveExercise(), { wrapper })

    const state = startSwitch(hook)
    await settleMicrotasks()

    expect(log).toEqual(['begin', 'post', `reload:${STAFF_ROOT_PATH}`])
    expect(state.settled).toBe(false) // pending forever: the queue is never released
    await waitFor(() => expect(hook.result.current.isPending).toBe(true))
    expect(window.sessionStorage.getItem(SWITCH_UNCONFIRMED_FLAG)).toBeNull()
  })

  it('a definite refusal (4xx) ends the guard, does not reload, and surfaces the error', async () => {
    const refusal = new StaffAssignmentError('conflict', { status: 409 })
    mockSwitch.mockImplementation(() => {
      log.push('post')
      return Promise.reject(refusal)
    })
    const hook = renderHook(() => useSetActiveExercise(), { wrapper })

    const state = startSwitch(hook)
    await settleMicrotasks()

    // `end` announces a deliberate stop, so consumers re-attach themselves: no bare start().
    expect(log).toEqual(['begin', 'post', 'end'])
    expect(state.outcome).toBe(refusal)
    await waitFor(() => expect(hook.result.current.isError).toBe(true))
    expect(window.sessionStorage.getItem(SWITCH_UNCONFIRMED_FLAG)).toBeNull()
  })

  it.each([
    ['a 503', { status: 503 }],
    ['a network error (no status)', {}],
    ['a 408 timeout', { status: 408 }],
  ])('an ambiguous failure (%s) flags the notice once, reloads, and never settles', async (_name, init) => {
    mockSwitch.mockImplementation(() => {
      log.push('post')
      return Promise.reject(new StaffAssignmentError('boom', init))
    })
    const hook = renderHook(() => useSetActiveExercise(), { wrapper })

    const state = startSwitch(hook)
    await settleMicrotasks()

    expect(log).toEqual(['begin', 'post', `reload:${STAFF_ROOT_PATH}`])
    expect(state.settled).toBe(false)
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
    const hook = renderHook(() => useSetActiveExercise(), { wrapper })

    startSwitch(hook)
    await settleMicrotasks()

    expect(log).toEqual(['begin', 'post', `reload:${STAFF_ROOT_PATH}`])
  })

  it('has no client-side timeout: a hung POST stays pending and blocks later switches (accepted, #866)', async () => {
    vi.useFakeTimers()
    try {
      mockSwitch.mockImplementation(id => {
        log.push(`post:${id}`)
        return new Promise(() => {})
      })
      const badge = renderHook(() => useSetActiveExercise(), { wrapper })
      const switcher = renderHook(() => useSetActiveExercise(), { wrapper })

      await act(async () => {
        void badge.result.current.mutateAsync('ex-b')
        void switcher.result.current.mutateAsync('ex-c')
        await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
      })

      // Nothing reloaded or timed out; the second switch is still queued behind the hung one.
      expect(log).toEqual(['begin', 'post:ex-b'])
      expect(badge.result.current.isPending).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('the shared axios client has no default timeout either', () => {
    expect(api.defaults.timeout ?? 0).toBe(0)
  })
})

describe('useSetActiveExercise - a reload that is slow or never happens', () => {
  it('after the fallback delay it only surfaces the error: latch and guard stay on', async () => {
    mockSwitch.mockImplementation(id => {
      log.push(`post:${id}`)
      return Promise.resolve(enrollment)
    })
    const hook = renderHook(() => useSetActiveExercise(), { wrapper })

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const state = startSwitch(hook, 'ex-b')
      await settleMicrotasks()
      // `assign` was called but the page has not unloaded: still pending.
      expect(log).toEqual(['begin', 'post:ex-b', `reload:${STAFF_ROOT_PATH}`])
      expect(state.settled).toBe(false)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(RELOAD_FALLBACK_MS + 1)
      })

      // The pending state ended with the message ...
      expect(state.settled).toBe(true)
      expect(state.outcome).toBeInstanceOf(StaffAssignmentError)
      expect((state.outcome as StaffAssignmentError).serverMessage).toBe(RELOAD_FAILED_MESSAGE)
      // ... but the guard was NOT lifted (no 'end'), so the hub stays down ...
      expect(log).toEqual(['begin', 'post:ex-b', `reload:${STAFF_ROOT_PATH}`])
      // ... and the latch is still set: a next switch does not POST and never settles.
      const next = startSwitch(hook, 'ex-c')
      await settleMicrotasks()
      expect(mockSwitch).toHaveBeenCalledTimes(1)
      expect(next.settled).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('useSetActiveExercise - a queued switch never fires during the reload', () => {
  it('success, then a queued switch to B: B is never POSTed', async () => {
    mockSwitch.mockImplementation(id => {
      log.push(`post:${id}`)
      return Promise.resolve(enrollment)
    })
    const badge = renderHook(() => useSetActiveExercise(), { wrapper })
    const switcher = renderHook(() => useSetActiveExercise(), { wrapper })

    const first = startSwitch(badge, 'ex-b')
    const second = startSwitch(switcher, 'ex-c')
    await settleMicrotasks()

    expect(mockSwitch).toHaveBeenCalledTimes(1) // exactly one POST
    expect(log).toEqual(['begin', 'post:ex-b', `reload:${STAFF_ROOT_PATH}`])
    expect(first.settled).toBe(false)
    expect(second.settled).toBe(false)
  })

  it('ambiguous failure, then a queued switch to B: B is never POSTed', async () => {
    mockSwitch.mockImplementation(id => {
      log.push(`post:${id}`)
      return Promise.reject(new StaffAssignmentError('boom', { status: 503 }))
    })
    const badge = renderHook(() => useSetActiveExercise(), { wrapper })
    const switcher = renderHook(() => useSetActiveExercise(), { wrapper })

    const first = startSwitch(badge, 'ex-b')
    const second = startSwitch(switcher, 'ex-c')
    await settleMicrotasks()

    expect(mockSwitch).toHaveBeenCalledTimes(1)
    expect(log).toEqual(['begin', 'post:ex-b', `reload:${STAFF_ROOT_PATH}`])
    expect(first.settled).toBe(false)
    expect(second.settled).toBe(false)
  })

  it('a refusal releases the queue: the next switch is sent', async () => {
    mockSwitch
      .mockImplementationOnce(id => {
        log.push(`post:${id}`)
        return Promise.reject(new StaffAssignmentError('conflict', { status: 409 }))
      })
      .mockImplementationOnce(id => {
        log.push(`post:${id}`)
        return Promise.resolve(enrollment)
      })
    const badge = renderHook(() => useSetActiveExercise(), { wrapper })
    const switcher = renderHook(() => useSetActiveExercise(), { wrapper })

    startSwitch(badge, 'ex-b')
    startSwitch(switcher, 'ex-c')
    await settleMicrotasks()

    expect(log).toEqual([
      'begin',
      'post:ex-b',
      'end',
      'begin',
      'post:ex-c',
      `reload:${STAFF_ROOT_PATH}`,
    ])
  })
})

describe('useSetActiveExercise - a session that ends mid-switch', () => {
  it('a sign-out while the POST is in flight: the settling POST neither reloads nor flags', async () => {
    let settle: (value: typeof enrollment) => void = () => {}
    mockSwitch.mockImplementation(() => {
      log.push('post')
      return new Promise(resolve => {
        settle = resolve
      })
    })
    const hook = renderHook(() => useSetActiveExercise(), { wrapper })
    const state = startSwitch(hook)
    await settleMicrotasks()

    act(() => runSessionResets()) // sign-out
    await act(async () => {
      settle(enrollment)
      await Promise.resolve()
    })
    await settleMicrotasks()

    // The session reset lifted the guard ("end"); the settling POST then did nothing: no reload.
    expect(log).toEqual(['begin', 'post', 'end'])
    expect(state.settled).toBe(true) // the previous session's switch settles harmlessly
    expect(window.sessionStorage.getItem(SWITCH_UNCONFIRMED_FLAG)).toBeNull()
  })

  it('an ambiguous failure after a sign-out sets no flag and does not reload', async () => {
    let fail: (error: Error) => void = () => {}
    mockSwitch.mockImplementation(() => {
      log.push('post')
      return new Promise((_resolve, reject) => {
        fail = reject
      })
    })
    const hook = renderHook(() => useSetActiveExercise(), { wrapper })
    startSwitch(hook)
    await settleMicrotasks()

    act(() => runSessionResets())
    await act(async () => {
      fail(new StaffAssignmentError('boom', { status: 503 }))
      await Promise.resolve()
    })
    await settleMicrotasks()

    expect(log).toEqual(['begin', 'post', 'end']) // 'end' is the session reset's; no reload
    expect(window.sessionStorage.getItem(SWITCH_UNCONFIRMED_FLAG)).toBeNull()
  })

  it('the session reset clears a pending unconfirmed flag', () => {
    window.sessionStorage.setItem(SWITCH_UNCONFIRMED_FLAG, String(Date.now()))

    runSessionResets()

    expect(window.sessionStorage.getItem(SWITCH_UNCONFIRMED_FLAG)).toBeNull()
  })

  it('a stale flag (older than the max age) is ignored', () => {
    const now = 1_000_000
    window.sessionStorage.setItem(SWITCH_UNCONFIRMED_FLAG, String(now - 61_000))

    expect(consumeSwitchUnconfirmedFlag(now)).toBe(false)
    expect(window.sessionStorage.getItem(SWITCH_UNCONFIRMED_FLAG)).toBeNull() // still cleared

    window.sessionStorage.setItem(SWITCH_UNCONFIRMED_FLAG, String(now - 5_000))
    expect(consumeSwitchUnconfirmedFlag(now)).toBe(true)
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

    startSwitch(badge, 'ex-b')
    startSwitch(switcher, 'ex-c')
    await settleMicrotasks()
    expect(mockSwitch).toHaveBeenCalledTimes(1) // the second hook's POST is queued behind the first
    expect(log).toEqual(['begin', 'post:ex-b'])

    await act(async () => {
      settleFirst(new StaffAssignmentError('conflict', { status: 409 }))
      await Promise.resolve()
    })
    await settleMicrotasks()

    expect(mockSwitch).toHaveBeenCalledTimes(2)
    expect(log).toEqual([
      'begin',
      'post:ex-b',
      'end',
      'begin',
      'post:ex-c',
      `reload:${STAFF_ROOT_PATH}`,
    ])
  })
})

/**
 * features/staff/hooks/useSetActiveExercise.reload.test.tsx
 * ---------------------------------------------------------------------------
 * #856: a staff exercise switch RELOADS the console instead of keeping in-memory state correct
 * across a live switch. Asserted with `window.location.assign` stubbed and the hub connection's
 * `stop` / `start` spied, in one ordered log:
 *  - the hub is stopped (plain `stop()`) BEFORE the POST is sent;
 *  - a successful switch reloads into the staff root (`/staff`), and does not restart the hub;
 *  - a DEFINITE refusal (4xx) restarts the hub on the current scope, does NOT reload, and the
 *    error still surfaces;
 *  - an AMBIGUOUS failure (5xx, or no answer at all, or a 408) reloads, so boot re-reads the
 *    server's truth;
 *  - there is no client-side timeout: a POST that never settles leaves the mutation pending and
 *    neither reloads nor restarts anything, however long it takes.
 */
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { realtimeConnection } from '@/core/realtime/connection'
import { STAFF_ROOT_PATH } from '@/features/app-shell/staffRouting'
import { setActiveExercise, StaffAssignmentError } from '../services/staffAssignmentsService'
import { useSetActiveExercise } from './useSetActiveExercise'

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

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

let log: string[]
const originalLocation = window.location

beforeEach(() => {
  log = []
  vi.restoreAllMocks()
  mockSwitch.mockReset()
  vi.spyOn(realtimeConnection, 'stop').mockImplementation(() => {
    log.push('stop')
    return Promise.resolve()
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

    expect(log).toEqual(['stop', 'post', `reload:${STAFF_ROOT_PATH}`])
    expect(outcome).toEqual(enrollment)
  })

  it('a definite refusal (4xx) restarts the hub, does not reload, and surfaces the error', async () => {
    const refusal = new StaffAssignmentError('conflict', { status: 409 })
    mockSwitch.mockImplementation(() => {
      log.push('post')
      return Promise.reject(refusal)
    })

    const { outcome, result } = await switchTo()

    expect(log).toEqual(['stop', 'post', 'start'])
    expect(outcome).toBe(refusal)
    expect(result.current.isError).toBe(true)
  })

  it.each([
    ['a 503', { status: 503 }],
    ['a network error (no status)', {}],
    ['a 408 timeout', { status: 408 }],
  ])('an ambiguous failure (%s) reloads, so boot re-reads the server truth', async (_name, init) => {
    const failure = new StaffAssignmentError('boom', init)
    mockSwitch.mockImplementation(() => {
      log.push('post')
      return Promise.reject(failure)
    })

    const { outcome } = await switchTo()

    expect(log).toEqual(['stop', 'post', `reload:${STAFF_ROOT_PATH}`])
    expect(outcome).toBe(failure)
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

      expect(log).toEqual(['stop', 'post'])
      expect(result.current.isPending).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

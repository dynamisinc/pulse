/**
 * features/staffShell/chromeSettings/useStaffMarking.test.tsx
 * ---------------------------------------------------------------------------
 * #940 (JD-15): the staff header's classification marking is the exercise's top banner text, or
 * `STAFF_CLASSIFICATION` when none is set, while loading, on a failed read, and at org scope.
 * Chrome switched off keeps the marking. Other staff screens re-read the setting every 30 s.
 *
 * `useResolvedScope` is driven by a test variable so the org case can be checked here (the
 * shared `withExerciseScope` helper only ever reports an exercise scope).
 */
import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResolvedScope } from '@/core/exerciseContext'
import type { ChromeSettings } from './chromeSettingsService'
import { getChromeSettings } from './chromeSettingsService'
import { STAFF_CLASSIFICATION, STAFF_MARKING_REFRESH_MS, useStaffMarking } from './useStaffMarking'

let resolvedScope: ResolvedScope
vi.mock('@/core/exerciseContext', () => ({
  useResolvedScope: () => resolvedScope,
}))

vi.mock('./chromeSettingsService', async importOriginal => ({
  ...(await importOriginal<typeof import('./chromeSettingsService')>()),
  getChromeSettings: vi.fn(),
}))

const EXERCISE_SCOPE: ResolvedScope = {
  kind: 'exercise',
  scope: { exerciseId: 'ex-1', exerciseName: 'Test exercise', timeZone: 'UTC', status: 'active' },
}

const settings = (overrides: Partial<ChromeSettings> = {}): ChromeSettings => ({
  exerciseId: 'ex-1',
  chromeEnabled: true,
  watermarkEnabled: true,
  topText: null,
  topFg: null,
  topBg: null,
  bottomText: null,
  bottomFg: null,
  bottomBg: null,
  ...overrides,
})

const mockGet = vi.mocked(getChromeSettings)

function renderMarking() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return renderHook(() => useStaffMarking(), { wrapper })
}

beforeEach(() => {
  resolvedScope = EXERCISE_SCOPE
  mockGet.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useStaffMarking (#940)', () => {
  it('keeps the FOUO default as the shipped marking', () => {
    expect(STAFF_CLASSIFICATION).toBe('UNCLASSIFIED // FOUO')
  })

  it('shows the top banner text the planner set, trimmed', async () => {
    mockGet.mockResolvedValue(settings({ topText: '  SECRET // EXERCISE ONLY  ' }))
    const { result } = renderMarking()
    await waitFor(() => expect(result.current).toBe('SECRET // EXERCISE ONLY'))
  })

  it('shows the default while the setting loads', () => {
    mockGet.mockReturnValue(new Promise(() => {}))
    const { result } = renderMarking()
    expect(result.current).toBe(STAFF_CLASSIFICATION)
  })

  it.each([
    ['not set (null)', null],
    ['blank', '   '],
  ])('shows the default when the top banner is %s', async (_name, topText) => {
    mockGet.mockResolvedValue(settings({ topText }))
    const { result } = renderMarking()
    await waitFor(() => expect(mockGet).toHaveBeenCalled())
    await act(async () => {})
    expect(result.current).toBe(STAFF_CLASSIFICATION)
  })

  it('shows the default when the read fails', async () => {
    mockGet.mockRejectedValue(new Error('403'))
    const { result } = renderMarking()
    await waitFor(() => expect(mockGet).toHaveBeenCalled())
    await act(async () => {})
    expect(result.current).toBe(STAFF_CLASSIFICATION)
  })

  it('keeps the set text when compliance chrome is switched off', async () => {
    mockGet.mockResolvedValue(settings({ chromeEnabled: false, topText: 'EXERCISE MARKING' }))
    const { result } = renderMarking()
    await waitFor(() => expect(result.current).toBe('EXERCISE MARKING'))
  })

  it('shows the default at org scope and sends no request', async () => {
    resolvedScope = { kind: 'org' }
    mockGet.mockResolvedValue(settings({ topText: 'SHOULD NOT SHOW' }))
    const { result } = renderMarking()
    await act(async () => {})
    expect(result.current).toBe(STAFF_CLASSIFICATION)
    expect(mockGet).not.toHaveBeenCalled()
  })

  it('picks up a change made on another screen within 30 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    mockGet.mockResolvedValue(settings({ topText: 'FIRST MARKING' }))
    const { result } = renderMarking()
    await waitFor(() => expect(result.current).toBe('FIRST MARKING'))

    mockGet.mockResolvedValue(settings({ topText: 'SECOND MARKING' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STAFF_MARKING_REFRESH_MS - 1_000)
    })
    expect(result.current).toBe('FIRST MARKING')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    await waitFor(() => expect(result.current).toBe('SECOND MARKING'))
  })
})

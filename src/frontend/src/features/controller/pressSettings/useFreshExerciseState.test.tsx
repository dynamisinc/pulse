/** The live read behind the mid-exercise confirm (the mock path is covered by the panel tests). */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { api } from '@/core/services/api'
import { useFreshExerciseState } from './useFreshExerciseState'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1' }),
  useExerciseScopeRefresh: () => vi.fn(),
}))

afterEach(() => vi.restoreAllMocks())

const read = () => renderHook(() => useFreshExerciseState()).result.current()
const answer = (data: unknown) => vi.spyOn(api, 'get').mockResolvedValue({ data })

describe('useFreshExerciseState (live)', () => {
  it('returns the state the server reports now', async () => {
    const get = answer({ exerciseId: 'ex-1', state: 'live', allowedTransitions: [] })
    await expect(read()).resolves.toBe('live')
    expect(get.mock.calls[0]?.[0]).toBe('/staff/exercise-lifecycle')
  })

  it('cannot tell for another exercise or a failed read', async () => {
    answer({ exerciseId: 'ex-2', state: 'build', allowedTransitions: [] })
    await expect(read()).resolves.toBeUndefined()
    vi.spyOn(api, 'get').mockRejectedValue(new Error('down'))
    await expect(read()).resolves.toBeUndefined()
  })
})

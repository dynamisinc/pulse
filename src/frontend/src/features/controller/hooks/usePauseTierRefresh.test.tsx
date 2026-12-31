/** #1103: a controller's console follows a pause or resume that another controller made. */
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { refreshPauseTierFromServer } from './usePauseState'
import { PAUSE_TIER_REFRESH_MS, usePauseTierRefresh } from './usePauseTierRefresh'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1' }),
}))
vi.mock('./usePauseState', () => ({ refreshPauseTierFromServer: vi.fn(() => Promise.resolve()) }))

const refresh = vi.mocked(refreshPauseTierFromServer)
let visibility: DocumentVisibilityState

beforeEach(() => {
  vi.useFakeTimers()
  refresh.mockClear()
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('usePauseTierRefresh', () => {
  it('re-reads on the interval, rests while the tab is hidden, and reads on return', () => {
    const { unmount } = renderHook(() => usePauseTierRefresh(true))
    vi.advanceTimersByTime(PAUSE_TIER_REFRESH_MS)
    expect(refresh).toHaveBeenCalledExactlyOnceWith('ex-1')

    visibility = 'hidden'
    vi.advanceTimersByTime(PAUSE_TIER_REFRESH_MS * 2)
    expect(refresh).toHaveBeenCalledTimes(1)

    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(refresh).toHaveBeenCalledTimes(2)

    unmount()
    vi.advanceTimersByTime(PAUSE_TIER_REFRESH_MS)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('does nothing when it is not enabled', () => {
    renderHook(() => usePauseTierRefresh(false))
    vi.advanceTimersByTime(PAUSE_TIER_REFRESH_MS)
    expect(refresh).not.toHaveBeenCalled()
  })
})

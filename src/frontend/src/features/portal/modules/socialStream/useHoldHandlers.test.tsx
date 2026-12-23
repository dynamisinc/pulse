/**
 * Story 10 (#774): the hold's pending release does not outlive the list.
 */
import type { FocusEvent } from 'react'
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCoalescer } from './coalescer'
import { useHoldHandlers } from './useHoldHandlers'

afterEach(() => vi.useRealTimers())

describe('useHoldHandlers', () => {
  it('clears the pending release on unmount', () => {
    vi.useFakeTimers()
    const store = createCoalescer<string>({ size: 1, key: item => item })
    const setHeld = vi.spyOn(store, 'setHeld')
    const view = renderHook(() => useHoldHandlers(store, 0))
    const list = document.createElement('div')
    act(() => view.result.current.onBlur({
      currentTarget: list,
      relatedTarget: null,
    } as unknown as FocusEvent<HTMLDivElement>))
    setHeld.mockClear()
    view.unmount()
    vi.advanceTimersByTime(1_000)
    expect(setHeld).not.toHaveBeenCalled()
  })
})

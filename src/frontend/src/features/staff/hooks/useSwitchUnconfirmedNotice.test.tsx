/**
 * features/staff/hooks/useSwitchUnconfirmedNotice.test.tsx
 * ---------------------------------------------------------------------------
 * After an ambiguous exercise-switch failure the console reloads with a one-shot
 * `sessionStorage` flag. The staff header's hook shows the toast ONCE after boot and clears the
 * flag; nothing is shown when the flag is absent, and a second mount (or StrictMode's double
 * effect) never repeats it.
 */
import { StrictMode } from 'react'
import { renderHook } from '@testing-library/react'
import { toast } from 'react-toastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SWITCH_UNCONFIRMED_FLAG, SWITCH_UNCONFIRMED_MESSAGE } from './useSetActiveExercise'
import { useSwitchUnconfirmedNotice } from './useSwitchUnconfirmedNotice'

vi.mock('react-toastify', () => ({ toast: { warn: vi.fn() } }))

beforeEach(() => {
  window.sessionStorage.clear()
  vi.mocked(toast.warn).mockClear()
})
afterEach(() => {
  window.sessionStorage.clear()
})

describe('useSwitchUnconfirmedNotice', () => {
  it('shows the toast once and clears the flag, even under StrictMode and a second mount', () => {
    window.sessionStorage.setItem(SWITCH_UNCONFIRMED_FLAG, String(Date.now()))

    renderHook(() => useSwitchUnconfirmedNotice(), { wrapper: StrictMode })
    renderHook(() => useSwitchUnconfirmedNotice())

    expect(toast.warn).toHaveBeenCalledTimes(1)
    expect(toast.warn).toHaveBeenCalledWith(SWITCH_UNCONFIRMED_MESSAGE)
    expect(window.sessionStorage.getItem(SWITCH_UNCONFIRMED_FLAG)).toBeNull()
  })

  it('ignores (and clears) a stale flag left by an earlier session', () => {
    window.sessionStorage.setItem(SWITCH_UNCONFIRMED_FLAG, String(Date.now() - 10 * 60 * 1000))

    renderHook(() => useSwitchUnconfirmedNotice())

    expect(toast.warn).not.toHaveBeenCalled()
    expect(window.sessionStorage.getItem(SWITCH_UNCONFIRMED_FLAG)).toBeNull()
  })

  it('says nothing when the flag is absent', () => {
    renderHook(() => useSwitchUnconfirmedNotice())

    expect(toast.warn).not.toHaveBeenCalled()
  })

  it('the message tells the human what to check', () => {
    expect(SWITCH_UNCONFIRMED_MESSAGE).toBe(
      "We couldn't confirm the change. Check the exercise or organization shown in the header.",
    )
  })
})

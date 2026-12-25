/**
 * Story 17: the session is counted only when the `portal_view` event was built, so a failed
 * build does not use up the one view.
 */
import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildAndEmit } from '@/core/telemetry'
import { resetPortalViewTelemetry, usePortalViewTelemetry } from './usePortalViewTelemetry'

vi.mock('@/core/telemetry', () => ({ buildAndEmit: vi.fn() }))
vi.mock('@/core/auth', () => ({
  useSession: () => ({ accountId: 'acct-view', actingHumanId: 'human-view', isReadOnly: false }),
}))
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-view', timeZone: 'America/New_York' }),
}))

const mount = (enabled = true) => renderHook(() => usePortalViewTelemetry({ enabled })).unmount()

beforeEach(() => {
  resetPortalViewTelemetry()
  vi.mocked(buildAndEmit).mockReset()
})

describe('usePortalViewTelemetry', () => {
  it('tries again after a failed build, then stops once one event exists', () => {
    vi.mocked(buildAndEmit).mockReturnValueOnce(null).mockReturnValue({} as never)
    mount()
    mount()
    mount()
    expect(buildAndEmit).toHaveBeenCalledTimes(2)
  })

  it('does nothing while disabled, and disabled mounts do not count', () => {
    vi.mocked(buildAndEmit).mockReturnValue({} as never)
    mount(false)
    expect(buildAndEmit).not.toHaveBeenCalled()
    mount()
    expect(buildAndEmit).toHaveBeenCalledTimes(1)
  })
})

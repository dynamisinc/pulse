/**
 * features/controller/personaEdit/usePersonaLifecycle.warn.test.tsx
 * With no exercise scope mounted, the lifecycle action still succeeds but its XC-004 telemetry
 * cannot be attributed to an exercise: the hook says so with a `console.warn` instead of
 * silently emitting nothing (persona templates story, #53, PR review fold).
 */
import { renderHook, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import { resetMockPersonaEdits } from './personaEditMock'
import { usePersonaLifecycle } from './usePersonaLifecycle'

beforeEach(() => {
  resetMockPersonaEdits()
  resetTelemetryBuffer()
})
afterEach(() => {
  resetMockPersonaEdits()
  vi.restoreAllMocks()
})

describe('usePersonaLifecycle without an exercise scope', () => {
  it('warns that telemetry was skipped and emits nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { result } = renderHook(() => usePersonaLifecycle())
    let ok = false
    await act(async () => {
      ok = await result.current.archive({ id: 'persona-tbrandt41' })
    })
    expect(ok).toBe(true)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('persona_archive telemetry was skipped'))
    expect(getEmittedTelemetryEvents()).toHaveLength(0)
  })
})

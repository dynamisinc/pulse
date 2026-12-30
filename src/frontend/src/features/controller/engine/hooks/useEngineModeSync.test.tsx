/**
 * #1103: the kill-switch position follows the server's engine settings, so an engine stopped by
 * hand is still known after a page reload, and a change of pause tier asks for a fresh read.
 */
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineSettingsAutonomy, EngineSettingsDto } from './useEngineSettings'
import type { PauseTier } from '../../hooks/usePauseState'
import * as liveActions from '../services/liveEngineControlActions'
import { engineControlStore, useEngineControl } from './useEngineControl'
import { serverModeOf, useEngineModeSync } from './useEngineModeSync'

const EXERCISE = 'ex-sync-1'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-sync-1', timeZone: 'UTC' }),
}))
vi.mock('../../identity/controllerIdentity', () => ({
  useControllerIdentity: () => ({ actingHumanId: 'human-1', role: 'controller' }),
}))
vi.mock('../services/liveEngineControlActions', () => ({ setMode: vi.fn() }))

let tier: PauseTier = 'running'
vi.mock('../../hooks/usePauseState', () => ({ usePauseState: () => ({ tier }) }))

function autonomy(overrides: Partial<EngineSettingsAutonomy> = {}): EngineSettingsAutonomy {
  return {
    swampedMode: false,
    generationStopped: false,
    safetyClampActive: false,
    degradedReason: null,
    exerciseDefaultLevel: 'suggest',
    effectiveLevel: 'suggest',
    ...overrides,
  }
}
const read = (overrides: Partial<EngineSettingsAutonomy> = {}) =>
  ({ autonomy: autonomy(overrides) }) as EngineSettingsDto
const mode = () => engineControlStore.getSnapshot(EXERCISE)

beforeEach(() => {
  tier = 'running'
  engineControlStore.resetForTests()
  vi.mocked(liveActions.setMode).mockReset()
})

describe('serverModeOf', () => {
  it.each([
    [null, null],
    [autonomy(), 'live'],
    [autonomy({ generationStopped: true, safetyClampActive: true }), 'stop'],
    [autonomy({ safetyClampActive: true }), 'suggest-only'],
    [autonomy({ safetyClampActive: true, degradedReason: 'provider down' }), 'suggest-only'],
  ] as const)('%o reads %s', (input, expected) => {
    expect(serverModeOf(input)).toBe(expected)
  })
})

describe('useEngineModeSync', () => {
  it('learns a stop made before this page loaded, and a later start by somebody else', () => {
    const refresh = vi.fn()
    const { rerender } = renderHook(({ settings }) => useEngineModeSync(settings, refresh), {
      initialProps: { settings: null as EngineSettingsDto | null },
    })
    expect(mode().modeKnown).toBe(false)

    rerender({ settings: read({ generationStopped: true }) })
    expect(mode()).toMatchObject({ mode: 'stop', modeKnown: true })

    rerender({ settings: read() })
    expect(mode()).toMatchObject({ mode: 'live', modeKnown: true })
    expect(liveActions.setMode).not.toHaveBeenCalled()
  })

  it('ignores a read that lands while this console\'s own press is unanswered', async () => {
    let answer: () => void = () => undefined
    vi.mocked(liveActions.setMode).mockReturnValue(new Promise(done => {
      answer = () => done(undefined)
    }))
    const refresh = vi.fn()
    const { result, rerender } = renderHook(
      ({ settings }) => {
        useEngineModeSync(settings, refresh)
        return useEngineControl()
      },
      { initialProps: { settings: read() } },
    )
    act(() => result.current.setMode('stop'))
    rerender({ settings: read() }) // read before the press reached the server
    expect(mode().mode).toBe('stop')

    await act(async () => { answer() })
    rerender({ settings: read({ generationStopped: true }) })
    expect(mode().mode).toBe('stop')
  })

  it('ignores a read that began before the press and lands after its answer', async () => {
    vi.mocked(liveActions.setMode).mockResolvedValue(undefined)
    const { result } = renderHook(() => useEngineControl())
    const readAt = engineControlStore.modeRevision(EXERCISE)

    await act(async () => { result.current.setMode('stop') })
    act(() => engineControlStore.followServerMode(EXERCISE, 'live', readAt))
    expect(mode().mode).toBe('stop')

    // A read begun after the answer is believed.
    const fresh = engineControlStore.modeRevision(EXERCISE)
    act(() => engineControlStore.followServerMode(EXERCISE, 'live', fresh))
    expect(mode().mode).toBe('live')
  })

  it('asks for a fresh read when the pause tier changes, and not before', () => {
    const refresh = vi.fn()
    const { rerender } = renderHook(() => useEngineModeSync(null, refresh))
    expect(refresh).not.toHaveBeenCalled()
    tier = 'engine'
    rerender()
    expect(refresh).toHaveBeenCalledTimes(1)
  })
})

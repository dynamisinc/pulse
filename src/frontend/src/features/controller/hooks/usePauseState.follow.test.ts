/**
 * features/controller/hooks/usePauseState.follow.test.ts
 * ---------------------------------------------------------------------------
 * The console follows a freeze it did not make (another controller's, or a pause in a
 * connected Cadence exercise): the server's clock push says the tier shown is out of
 * date, so it is read again.
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetClientSession } from '@/core/auth/endSession'
import { resetExerciseClock, serverExerciseClock, setExerciseClock } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import { setMode as setEngineMode } from '../engine/services/liveEngineControlActions'
import { useControllerIdentity } from '../identity/controllerIdentity'
import {
  fetchPauseTier,
  setPauseTier,
  type PauseTierServerState,
} from '../services/livePauseTierActions'
import { resetPauseStateForTest, usePauseState } from './usePauseState'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/exerciseContext', () => ({ useExerciseContext: vi.fn() }))
vi.mock('../identity/controllerIdentity', () => ({ useControllerIdentity: vi.fn() }))
vi.mock('../engine/services/liveEngineControlActions', async importOriginal => ({
  ...(await importOriginal<typeof import('../engine/services/liveEngineControlActions')>()),
  setMode: vi.fn(),
}))
vi.mock('../services/livePauseTierActions', async importOriginal => ({
  ...(await importOriginal<typeof import('../services/livePauseTierActions')>()),
  fetchPauseTier: vi.fn(),
  setPauseTier: vi.fn(),
}))

const state = (tier: PauseTierServerState['tier']): PauseTierServerState =>
  ({ tier, clockFrozen: tier === 'freeze' })

const pushClock = (frozen: boolean) =>
  act(async () => serverExerciseClock.apply({
    started: true,
    frozen,
    scenarioTime: '2026-10-21T14:00:00.000Z',
    serverTime: '2026-10-21T15:00:00.000Z',
  }))

beforeEach(() => {
  vi.mocked(useExerciseContext).mockReturnValue({
    exerciseId: 'ex-1', exerciseName: 'X', timeZone: 'UTC', status: 'active',
  })
  vi.mocked(useControllerIdentity).mockReturnValue({
    actingHumanId: 'h-1', callSign: 'C1', role: 'controller',
  })
  resetPauseStateForTest()
  resetTelemetryBuffer()
  setExerciseClock(serverExerciseClock)
  vi.mocked(fetchPauseTier).mockReset().mockResolvedValue(state('running'))
  vi.mocked(setPauseTier).mockReset()
  vi.mocked(setEngineMode).mockReset().mockReturnValue(new Promise(() => {}))
})

afterEach(() => {
  resetPauseStateForTest()
  serverExerciseClock.reset()
  resetExerciseClock()
})

describe('usePauseState follows a freeze made elsewhere', () => {
  it('shows it when it starts and when it ends, and records no action of its own', async () => {
    const { result } = renderHook(() => usePauseState())
    await pushClock(false)

    vi.mocked(fetchPauseTier).mockResolvedValue(state('freeze'))
    await pushClock(true)
    await waitFor(() => expect(result.current.tier).toBe('freeze'))

    vi.mocked(fetchPauseTier).mockResolvedValue(state('engine'))
    await pushClock(false)
    await waitFor(() => expect(result.current.tier).toBe('engine'))

    expect(setPauseTier).not.toHaveBeenCalled()
    expect(getEmittedTelemetryEvents()).toHaveLength(0)
  })

  it('asks again when the world resumes while it is reading the freeze', async () => {
    const { result } = renderHook(() => usePauseState())
    await pushClock(false)
    let answerStale: (server: PauseTierServerState) => void = () => {}
    vi.mocked(fetchPauseTier)
      .mockReturnValueOnce(new Promise(resolve => { answerStale = resolve }))
    await pushClock(true)
    await pushClock(false)

    await act(async () => answerStale(state('freeze')))

    expect(result.current.tier).toBe('running')
    expect(serverExerciseClock.isFrozen).toBe(false)
  })

  it('tells the server when the controller chooses a freeze that is already in place', async () => {
    const { result } = renderHook(() => usePauseState())
    vi.mocked(fetchPauseTier).mockResolvedValue(state('freeze'))
    await pushClock(false)
    await pushClock(true)
    await waitFor(() => expect(result.current.tier).toBe('freeze'))

    vi.mocked(setPauseTier).mockRejectedValueOnce(new Error('offline'))
    await act(async () => result.current.setTier('freeze'))

    expect(setPauseTier).toHaveBeenCalledTimes(1)
    expect(result.current.tier).toBe('freeze')
    expect(result.current.refusal?.reason).toMatch(/could not be reached/)
  })

  it('does not believe the first read either when the world resumes meanwhile', async () => {
    await pushClock(true)
    let answerStale: (server: PauseTierServerState) => void = () => {}
    vi.mocked(fetchPauseTier)
      .mockReturnValueOnce(new Promise(resolve => { answerStale = resolve }))
    const { result } = renderHook(() => usePauseState())
    await pushClock(false)

    await act(async () => answerStale(state('freeze')))

    expect(result.current.tier).toBe('running')
  })

  it('drops the refusal of a repeated freeze once the controller has resumed', async () => {
    const { result } = renderHook(() => usePauseState())
    vi.mocked(fetchPauseTier).mockResolvedValue(state('freeze'))
    await pushClock(false)
    await pushClock(true)
    await waitFor(() => expect(result.current.tier).toBe('freeze'))
    let refuse: (error: Error) => void = () => {}
    vi.mocked(setPauseTier)
      .mockReturnValueOnce(new Promise((_, reject) => { refuse = reject }))
      .mockResolvedValueOnce(state('running'))

    act(() => result.current.setTier('freeze'))
    await act(async () => result.current.setTier('running'))
    await act(async () => refuse(new Error('offline')))

    expect(result.current.refusal).toBeNull()
  })

  it('still follows in the next session when an earlier one left a click unanswered', async () => {
    const { result } = renderHook(() => usePauseState())
    await pushClock(false)
    vi.mocked(setPauseTier).mockReturnValueOnce(new Promise(() => {}))
    act(() => result.current.setTier('engine'))
    act(() => resetClientSession())
    await pushClock(false)

    vi.mocked(fetchPauseTier).mockResolvedValue(state('freeze'))
    await pushClock(true)
    await waitFor(() => expect(result.current.tier).toBe('freeze'))
  })

  it('does not let the push for an earlier click undo a later one still on its way', async () => {
    const { result } = renderHook(() => usePauseState())
    await pushClock(false)
    vi.mocked(fetchPauseTier).mockClear()
    vi.mocked(setPauseTier).mockResolvedValueOnce(state('freeze'))
    let answerResume: (server: PauseTierServerState) => void = () => {}
    vi.mocked(setPauseTier).mockReturnValueOnce(new Promise(resolve => { answerResume = resolve }))

    await act(async () => result.current.setTier('freeze'))
    act(() => result.current.setTier('running'))
    await pushClock(true)

    expect(result.current.tier).toBe('running')
    expect(fetchPauseTier).not.toHaveBeenCalled()

    vi.mocked(fetchPauseTier).mockResolvedValue(state('running'))
    await act(async () => answerResume(state('running')))
    await pushClock(false)
    expect(result.current.tier).toBe('running')
  })

  it('ignores an engine stop that fails after the state was reset', async () => {
    const first = renderHook(() => usePauseState())
    let failStop: (error: Error) => void = () => {}
    vi.mocked(setEngineMode)
      .mockReturnValueOnce(new Promise((_, reject) => { failStop = reject }))
    vi.mocked(setPauseTier).mockReturnValue(new Promise(() => {}))
    act(() => first.result.current.setTier('engine'))
    first.unmount()
    resetPauseStateForTest()

    const { result } = renderHook(() => usePauseState())
    await act(async () => result.current.setTier('freeze'))
    await act(async () => failStop(new Error('offline')))

    expect(setEngineMode).toHaveBeenCalledTimes(1)
    expect(result.current.tier).toBe('freeze')
  })
})

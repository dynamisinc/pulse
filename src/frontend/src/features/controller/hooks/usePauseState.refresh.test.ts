/**
 * features/controller/hooks/usePauseState.refresh.test.ts
 * ---------------------------------------------------------------------------
 * `refreshPauseTierFromServer` (demo-feedback story 11, Gate-1 L-B): the silent server adopt a
 * read-only console polls. Entering the server's `engine` tier stops the local engine; LEAVING it
 * (to a tier weaker than `freeze`) puts back the position the engine tier displaced, or `live`
 * when this runtime never saw one, and clears the remembered position. `freeze` keeps the engine
 * stopped. Live path only (the mock flag is off); the GET is mocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { engineControlStore } from '../engine/hooks/useEngineControl'
import { fetchPauseTier, type PauseTierServerState } from '../services/livePauseTierActions'
import { refreshPauseTierFromServer, resetPauseStateForTest } from './usePauseState'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('../services/livePauseTierActions', async importOriginal => ({
  ...(await importOriginal<typeof import('../services/livePauseTierActions')>()),
  fetchPauseTier: vi.fn(),
}))

const EXERCISE = 'ex-refresh-1'
const mockedFetch = vi.mocked(fetchPauseTier)

function serverSays(tier: PauseTierServerState['tier']): void {
  mockedFetch.mockResolvedValueOnce({ tier, clockFrozen: tier === 'freeze' })
}

const engineMode = () => engineControlStore.getSnapshot(EXERCISE).mode

beforeEach(() => {
  resetPauseStateForTest()
  engineControlStore.resetForTests()
  mockedFetch.mockReset()
})

afterEach(() => {
  resetPauseStateForTest()
  engineControlStore.resetForTests()
})

describe('refreshPauseTierFromServer: a tier read never moves the engine (#1103)', () => {
  // The pause read says nothing about the kill switch. Its position comes from the engine
  // settings (`useEngineModeSync`), so an engine stopped by hand is never
  // shown, or started, as live.
  it.each(['live', 'suggest-only', 'stop'] as const)(
    'leaves the engine on %s while the server enters and leaves the engine tier',
    async mode => {
      engineControlStore.adoptServerMode(EXERCISE, mode)
      for (const tier of ['engine', 'freeze', 'running', 'injects'] as const) {
        serverSays(tier)
        await refreshPauseTierFromServer(EXERCISE)
        expect(engineMode()).toBe(mode)
      }
    },
  )

  it('claims no engine position when the console opened in the middle of a pause', async () => {
    serverSays('engine')
    await refreshPauseTierFromServer(EXERCISE)
    serverSays('running')
    await refreshPauseTierFromServer(EXERCISE)
    expect(engineControlStore.getSnapshot(EXERCISE).modeKnown).toBe(false)
  })
})

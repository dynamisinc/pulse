import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PRELOAD_DELAY_MS, preloadWhenIdle } from './preloadWhenIdle'

const load = () => vi.fn(() => Promise.resolve())

describe('preloadWhenIdle', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('waits, then fetches one after another', async () => {
    const [first, second] = [load(), load()]
    preloadWhenIdle([first, second])
    expect(first).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(PRELOAD_DELAY_MS + 200)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('fetches nothing after it is stopped', async () => {
    const first = load()
    preloadWhenIdle([first])()
    await vi.advanceTimersByTimeAsync(PRELOAD_DELAY_MS * 2)
    expect(first).not.toHaveBeenCalled()
  })

  it('fetches nothing in data saver mode', async () => {
    vi.stubGlobal('navigator', { connection: { saveData: true } })
    const first = load()
    preloadWhenIdle([first])
    await vi.advanceTimersByTimeAsync(PRELOAD_DELAY_MS * 2)
    expect(first).not.toHaveBeenCalled()
  })
})

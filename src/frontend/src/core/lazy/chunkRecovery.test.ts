import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHUNK_RELOAD_COOLDOWN_MS, loadWithRecovery } from './chunkRecovery'

const missing = () => Promise.reject(new Error('404'))

describe('loadWithRecovery', () => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('returns what loaded', async () => {
    const reload = vi.fn()
    await expect(loadWithRecovery(() => Promise.resolve('page'), reload)).resolves.toBe('page')
    expect(reload).not.toHaveBeenCalled()
  })

  it('reloads once when a file is gone, then reports the failure instead of looping', async () => {
    const reload = vi.fn()
    void loadWithRecovery(missing, reload)
    await vi.advanceTimersByTimeAsync(0)
    expect(reload).toHaveBeenCalledTimes(1)

    await expect(loadWithRecovery(missing, reload)).rejects.toThrow('404')
    expect(reload).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(CHUNK_RELOAD_COOLDOWN_MS)
    void loadWithRecovery(missing, reload)
    await vi.advanceTimersByTimeAsync(0)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('never reloads offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const reload = vi.fn()
    await expect(loadWithRecovery(missing, reload)).rejects.toThrow('404')
    expect(reload).not.toHaveBeenCalled()
  })

  it('does not reload when it cannot record that it did', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const reload = vi.fn()
    await expect(loadWithRecovery(missing, reload)).rejects.toThrow('404')
    expect(reload).not.toHaveBeenCalled()
  })
})

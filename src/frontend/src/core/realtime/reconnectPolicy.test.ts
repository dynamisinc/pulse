import { describe, expect, it } from 'vitest'
import { RECONNECT_POLICY } from './connection'

const wait = (previousRetryCount: number, elapsedMilliseconds: number) =>
  RECONNECT_POLICY.nextRetryDelayInMilliseconds({
    previousRetryCount, elapsedMilliseconds, retryReason: new Error('dropped'),
  })

describe('RECONNECT_POLICY', () => {
  it('tries almost at once, and never waits longer than 6 seconds', () => {
    expect(wait(0, 0)).toBeLessThanOrEqual(500)
    for (const count of [1, 2, 5, 10]) {
      expect(wait(count, 10_000)).toBeGreaterThan(1_000)
      expect(wait(count, 10_000)).toBeLessThanOrEqual(6_000)
    }
  })

  it('gives up after a minute, so the feed can build a fresh connection', () => {
    expect(wait(12, 59_999)).not.toBeNull()
    expect(wait(13, 60_000)).toBeNull()
  })
})

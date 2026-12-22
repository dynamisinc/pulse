import { describe, expect, it } from 'vitest'
import { instantToLocal, localToInstant, minutesAhead, toOffsetIso } from './zonedScenarioTime'

const NY = 'America/New_York'

describe('zonedScenarioTime', () => {
  it('reads and writes in the exercise zone, with its offset', () => {
    const at = Date.parse('2026-12-02T16:20:00Z')
    expect(instantToLocal(at, NY)).toBe('2026-12-02T11:20')
    expect(localToInstant('2026-12-02T11:20', NY)).toBe(at)
    expect(toOffsetIso(at, NY)).toBe('2026-12-02T11:20:00-05:00')
    expect(toOffsetIso(at, 'Asia/Kolkata')).toBe('2026-12-02T21:50:00+05:30')
    expect(toOffsetIso(at, 'UTC')).toBe('2026-12-02T16:20:00+00:00')
  })

  it('handles the DST edges and refuses junk', () => {
    // Repeated hour: the earlier (daylight) instant. Skipped hour: moved forward.
    expect(localToInstant('2026-11-01T01:30', NY)).toBe(Date.parse('2026-11-01T05:30:00Z'))
    expect(localToInstant('2026-03-08T02:30', NY)).toBe(Date.parse('2026-03-08T07:30:00Z'))
    expect(localToInstant('', NY)).toBeNull()
  })

  it('rounds the default up to a whole minute', () => {
    expect(minutesAhead(Date.parse('2026-12-02T16:05:30Z'), 15))
      .toBe(Date.parse('2026-12-02T16:21:00Z'))
  })
})

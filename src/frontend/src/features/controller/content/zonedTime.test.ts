/**
 * features/controller/content/zonedTime.test.ts
 * ---------------------------------------------------------------------------
 * Pure unit tests of the exercise-zone <-> instant conversion behind the Schedule dialog. The edges
 * that matter: an ordinary winter and summer reading, the DST GAP (a reading that never happens is
 * moved forward by the gap), the AMBIGUOUS hour (the earlier instant), a zone ahead of UTC, a
 * round trip, an unparseable reading, and the labelled wall-clock formatter (Low 7).
 */
import { describe, expect, it } from 'vitest'
import { formatWall, instantToZonedLocal, zonedLocalToInstant } from './zonedTime'

const NY = 'America/New_York'
const iso = (local: string, zone: string): string | undefined =>
  zonedLocalToInstant(local, zone)?.toISOString()

describe('zonedLocalToInstant', () => {
  it('reads an ordinary winter and summer time with the right offset', () => {
    expect(iso('2026-12-02T15:30', NY)).toBe('2026-12-02T20:30:00.000Z') // EST, -5
    expect(iso('2026-07-01T15:30', NY)).toBe('2026-07-01T19:30:00.000Z') // EDT, -4
  })

  it('handles a zone ahead of UTC', () => {
    expect(iso('2026-12-02T09:00', 'Asia/Kolkata')).toBe('2026-12-02T03:30:00.000Z')
    expect(iso('2026-01-15T12:00', 'Pacific/Auckland')).toBe('2026-01-14T23:00:00.000Z')
  })

  it('moves a reading in the DST GAP forward by the gap (02:30 does not exist on 2026-03-08)', () => {
    expect(iso('2026-03-08T01:30', NY)).toBe('2026-03-08T06:30:00.000Z') // EST, before the gap
    expect(iso('2026-03-08T02:30', NY)).toBe('2026-03-08T07:30:00.000Z') // = 03:30 EDT
    expect(iso('2026-03-08T03:00', NY)).toBe('2026-03-08T07:00:00.000Z') // EDT, after the gap
    expect(instantToZonedLocal(new Date('2026-03-08T07:30:00.000Z'), NY)).toBe('2026-03-08T03:30')
  })

  it('takes the EARLIER instant for the ambiguous hour (01:30 happens twice on 2026-11-01)', () => {
    expect(iso('2026-11-01T00:30', NY)).toBe('2026-11-01T04:30:00.000Z') // EDT
    expect(iso('2026-11-01T01:30', NY)).toBe('2026-11-01T05:30:00.000Z') // first 01:30, EDT
    expect(iso('2026-11-01T02:30', NY)).toBe('2026-11-01T07:30:00.000Z') // EST
  })

  it('returns null for an unparseable reading', () => {
    for (const bad of ['', 'tomorrow', '2026-12-02', '2026-12-02 15:30', '2026-13-45T25:61x']) {
      expect(zonedLocalToInstant(bad, NY)).toBeNull()
    }
  })

  it('tolerates surrounding whitespace', () => {
    expect(iso('  2026-12-02T15:30  ', NY)).toBe('2026-12-02T20:30:00.000Z')
  })
})

describe('instantToZonedLocal', () => {
  it('round-trips every non-gap reading', () => {
    for (const local of ['2026-12-02T15:30', '2026-07-01T00:00', '2026-11-01T02:30', '2026-03-08T03:00']) {
      const instant = zonedLocalToInstant(local, NY)
      expect(instant && instantToZonedLocal(instant, NY)).toBe(local)
    }
  })

  it('names the exercise-zone wall reading, not the viewer\'s', () => {
    expect(instantToZonedLocal(new Date('2026-12-02T20:30:00Z'), 'Asia/Tokyo')).toBe('2026-12-03T05:30')
  })
})

describe('formatWall', () => {
  it('names the zone so the wall time is never mistaken for the exercise zone', () => {
    const text = formatWall(new Date('2026-12-02T20:30:00Z'))
    expect(text).toMatch(/2026/)
    expect(text).toMatch(/[A-Z]{2,5}|GMT[+-]\d+|UTC/) // a zone name or offset is present
  })

  it('formats an ISO string and returns "" for garbage', () => {
    expect(formatWall('2026-12-02T20:30:00Z')).not.toBe('')
    expect(formatWall('not a date')).toBe('')
  })
})

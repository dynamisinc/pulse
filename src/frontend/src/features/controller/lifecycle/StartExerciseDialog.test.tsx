/**
 * features/controller/lifecycle/StartExerciseDialog.test.tsx
 * ---------------------------------------------------------------------------
 * #1120: when the Start confirm says a scheduled start is still ahead, and in which zone.
 */
import { describe, expect, it } from 'vitest'
import { EARLY_START_MS, earlyStartText } from './earlyStart'

const START = '2027-01-12T15:00:00Z'
const at = (msBefore: number) => Date.parse(START) - msBefore

describe('earlyStartText', () => {
  it('gives the scheduled start in the exercise time zone when it is well ahead', () => {
    expect(earlyStartText(START, 'America/Chicago', at(2 * 60 * 60_000)))
      .toMatch(/Jan 12, 2027.*9:00:00\sAM CST/)
  })

  it.each([
    ['within the margin', START, 'UTC', at(EARLY_START_MS)],
    ['after the scheduled start', START, 'UTC', at(-60_000)],
    ['with no schedule', null, 'UTC', at(0)],
    ['before the settings load', undefined, undefined, at(0)],
    ['with an unreadable time', 'soon', 'UTC', at(0)],
    ['with an unknown time zone', START, 'Mars/Base', at(2 * EARLY_START_MS)],
  ])('says nothing %s', (_label, start, zone, now) => {
    expect(earlyStartText(start, zone, now)).toBeUndefined()
  })
})

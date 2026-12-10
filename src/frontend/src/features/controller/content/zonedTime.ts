/**
 * features/controller/content/zonedTime.ts
 * ---------------------------------------------------------------------------
 * The scenario / wall time PAIR the scheduling controls show (STAFF world, Cadence convention:
 * staff see both clocks, labelled; the participant world never sees the wall clock, COR-053).
 *
 *  - `zonedLocalToInstant` / `instantToZonedLocal` convert between an exercise-zone
 *    `datetime-local` value ("2026-12-02T15:30") and an instant, because a `datetime-local`
 *    input carries no zone and the exercise's scenario time is rendered in the exercise zone.
 *  - `wallEquivalent` is the wall-clock time at which a SCENARIO instant will occur if the
 *    scenario clock keeps running at 1:1 from now. It is an ESTIMATE (a pause or time jump moves
 *    it), so the UI labels it "about".
 *
 * Pure, no React. The scenario clock comes from `@/core/clock` (`scenarioNow`); the wall clock is
 * read directly, which is allowed on staff surfaces.
 */

import { scenarioNow } from '@/core/clock'

const LOCAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/

function partsOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant)
  const read = (type: string): number => Number(parts.find(part => part.type === type)?.value ?? '0')
  const asUtc = Date.UTC(read('year'), read('month') - 1, read('day'), read('hour'), read('minute'), read('second'))
  // Drop the milliseconds of `instant` so the difference is the zone offset alone.
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The instant a zone-local wall reading ("yyyy-MM-ddTHH:mm") denotes, or `null` when unparseable.
 *
 * DST edges follow the "compatible" rule (what `Temporal` and most calendars do):
 *  - an AMBIGUOUS reading (the hour that happens twice when clocks go back) takes the EARLIER
 *    instant (the first pass, still on daylight time);
 *  - a reading in the GAP (the hour that never happens when clocks go forward) is moved FORWARD by
 *    the gap, i.e. read with the offset in force just before it (02:30 becomes 03:30).
 */
export function zonedLocalToInstant(local: string, timeZone: string): Date | null {
  const match = LOCAL_PATTERN.exec(local.trim())
  if (!match) return null
  const [, year, month, day, hour, minute] = match.map(Number)
  const guess = Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1, hour ?? 0, minute ?? 0)
  if (Number.isNaN(guess)) return null
  const wanted = local.trim()
  const before = guess - partsOffsetMs(new Date(guess - DAY_MS), timeZone)
  const after = guess - partsOffsetMs(new Date(guess + DAY_MS), timeZone)
  const real = [before, after]
    .filter(candidate => instantToZonedLocal(new Date(candidate), timeZone) === wanted)
    .sort((left, right) => left - right)
  const chosen = real[0] ?? before
  const result = new Date(chosen)
  return Number.isNaN(result.getTime()) ? null : result
}

/** An instant as an exercise-zone `datetime-local` value ("yyyy-MM-ddTHH:mm"). */
export function instantToZonedLocal(instant: Date, timeZone: string): string {
  const shifted = new Date(instant.getTime() + partsOffsetMs(instant, timeZone))
  return shifted.toISOString().slice(0, 16)
}

/**
 * The wall-clock instant a scenario instant will occur at, assuming the clock keeps running 1:1.
 */
export function wallEquivalent(scenarioInstant: Date): Date {
  return new Date(Date.now() + (scenarioInstant.getTime() - scenarioNow().getTime()))
}

const wallFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
})

/**
 * A wall-clock instant for staff in the VIEWER's locale and zone, with the zone named
 * ("Dec 2, 2026, 3:30 PM EST"), so it is never mistaken for the exercise zone.
 */
export function formatWall(instant: Date | string): string {
  const date = typeof instant === 'string' ? new Date(instant) : instant
  return Number.isNaN(date.getTime()) ? '' : wallFormat.format(date)
}

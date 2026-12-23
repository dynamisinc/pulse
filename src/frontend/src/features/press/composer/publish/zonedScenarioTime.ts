/**
 * features/press/composer/publish/zonedScenarioTime.ts
 * ---------------------------------------------------------------------------
 * The embargo picker's time conversions (press-room story 08; COR-053). A `datetime-local`
 * input carries no zone, so its value ("2026-12-02T11:20") is read and written in the
 * EXERCISE time zone here, and the request carries an ISO instant with that zone's offset
 * (the server refuses a bare time).
 *
 * Pure arithmetic on epoch milliseconds: no wall clock, no `Date` construction, no locale
 * formatting of anything displayed (the `Intl` use below only reads numeric zone parts).
 *
 * DST: a repeated reading takes the earliest instant that is not before `notBefore` (so the
 * second 01:30 can be entered during the second pass), else the earlier one; a reading in the
 * skipped hour moves forward by the gap.
 *
 * World: participant. No UI.
 */

const LOCAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/
const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS

function zoneOffsetMs(epoch: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(epoch)
  const read = (type: string): number => Number(parts.find(p => p.type === type)?.value ?? '0')
  const asUtc = Date.UTC(
    read('year'), read('month') - 1, read('day'), read('hour'), read('minute'), read('second'),
  )
  return asUtc - Math.floor(epoch / 1000) * 1000
}

const pad = (value: number, size = 2): string => String(value).padStart(size, '0')

/** "yyyy-MM-ddTHH:mm" as the zone reads `epoch`. */
export function instantToLocal(epoch: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(epoch)
  const read = (type: string): string => parts.find(p => p.type === type)?.value ?? '00'
  return `${read('year')}-${read('month')}-${read('day')}T${read('hour')}:${read('minute')}`
}

/** The instant (epoch ms) a zone-local reading denotes, or null when it does not parse. */
export function localToInstant(
  local: string,
  timeZone: string,
  notBefore?: number,
): number | null {
  const match = LOCAL_PATTERN.exec(local)
  if (match === null) return null
  const [, year = 0, month = 1, day = 1, hour = 0, minute = 0] = match.map(Number)
  const guess = Date.UTC(year, month - 1, day, hour, minute)
  if (!Number.isFinite(guess)) return null
  const before = guess - zoneOffsetMs(guess - DAY_MS, timeZone)
  const after = guess - zoneOffsetMs(guess + DAY_MS, timeZone)
  const real = [before, after]
    .filter(candidate => instantToLocal(candidate, timeZone) === local)
    .sort((left, right) => left - right)
  const upcoming = notBefore === undefined ? undefined : real.find(at => at >= notBefore)
  return upcoming ?? real[0] ?? before
}

/** `epoch` as ISO-8601 with the zone's offset, e.g. "2026-12-02T11:20:00-05:00". */
export function toOffsetIso(epoch: number, timeZone: string): string {
  const offset = Math.round(zoneOffsetMs(epoch, timeZone) / MINUTE_MS)
  const sign = offset < 0 ? '-' : '+'
  const absolute = Math.abs(offset)
  return `${instantToLocal(epoch, timeZone)}:00${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`
}

/** The first whole minute at least `minutes` after `epoch` (the picker's default). */
export function minutesAhead(epoch: number, minutes: number): number {
  return Math.ceil((epoch + minutes * MINUTE_MS) / MINUTE_MS) * MINUTE_MS
}

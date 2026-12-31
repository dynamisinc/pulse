/** A start this much before the scheduled one is worth pointing out. */
export const EARLY_START_MS = 10 * 60_000

/**
 * The scheduled start as text in the exercise's time zone, or `undefined` when there is none, it
 * can't be read as a time, or it is not well ahead of `now`.
 */
export function earlyStartText(
  scheduledStartAt: string | null | undefined,
  timeZone: string | undefined,
  now: number,
): string | undefined {
  if (scheduledStartAt === null || scheduledStartAt === undefined) return undefined
  const start = Date.parse(scheduledStartAt)
  if (Number.isNaN(start) || start - now <= EARLY_START_MS) return undefined
  try {
    return new Intl.DateTimeFormat('en-US', {
      dateStyle: 'medium',
      timeStyle: 'long',
      timeZone,
    }).format(start)
  } catch {
    return undefined // An unknown time zone: say nothing rather than a time in the wrong one.
  }
}

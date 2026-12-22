/**
 * features/press/composer/sheet/countdown.ts
 * ---------------------------------------------------------------------------
 * The `ScheduledChip` countdown wording (press-room story 07). Pure: the caller supplies the
 * remaining scenario-time milliseconds.
 */

/** "in 19m", "in 1h 5m", "in 2d 3h", "in under a minute", or "now" once it is due. */
export function formatCountdown(remainingMs: number): string {
  if (remainingMs <= 0) return 'now'
  const minutes = Math.floor(remainingMs / 60_000)
  if (minutes < 1) return 'in under a minute'
  if (minutes < 60) return `in ${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    const rest = minutes % 60
    return rest === 0 ? `in ${hours}h` : `in ${hours}h ${rest}m`
  }
  const days = Math.floor(hours / 24)
  const restHours = hours % 24
  return restHours === 0 ? `in ${days}d` : `in ${days}d ${restHours}h`
}

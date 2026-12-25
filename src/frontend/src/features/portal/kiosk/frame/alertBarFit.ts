/**
 * features/portal/kiosk/frame/alertBarFit.ts
 * ---------------------------------------------------------------------------
 * How big the alert bar's type is on the display (story 18, #782; PRT-010, AC4). It scales with
 * the viewport width like the board does (28 px at 1920, 18.7 px at 1280, 56 px at 3840) and steps
 * down only while the bar is taller than `ALERT_BAR_MAX_SHARE` of the screen.
 *
 * The LAST step is where it stops: alerts outrank the board (PRT-010), so a bar still taller than
 * its share keeps every alert at that size and the board gets what is left. Nothing is clamped or
 * truncated; only a bar taller than the whole screen at the last step would run off it.
 *
 * World: participant (display). Pure.
 */

/** Type sizes in `vw`, largest first. */
export const ALERT_BAR_STEPS_VW = [1.4584, 1.25, 1.05, 0.9] as const

export const ALERT_BAR_MAX_SHARE = 0.55

/** The CSS custom property (set on the bar) that carries the chosen size. */
export const ALERT_BAR_TYPE_VAR = '--kiosk-alert-type'

export const alertBarType = (step: number): string =>
  `${ALERT_BAR_STEPS_VW[step] ?? ALERT_BAR_STEPS_VW[0]}vw`

/** The step to try next: one smaller while the bar is too tall and a smaller one exists. */
export function nextAlertBarStep(
  viewportHeight: number,
  barHeight: number,
  step: number,
): number {
  const tooTall = barHeight > viewportHeight * ALERT_BAR_MAX_SHARE
  return tooTall && step < ALERT_BAR_STEPS_VW.length - 1 ? step + 1 : step
}

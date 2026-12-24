/**
 * features/portal/kiosk/frame/shellKioskStyles.ts
 * ---------------------------------------------------------------------------
 * The document-level rules the display needs while the frame is mounted (story 18, #782),
 * rendered as a `<style>` so they leave with it:
 *   - no page scroll;
 *   - the shell's alert bar at display size (its inline sizes are 11-13px, hence `!important`)
 *     (scaled with the viewport and fitted by `useAlertBarFit`) and without the pointer;
 *     "Details" is a pure control, so it is not drawn. The bar publishes its own height, so the
 *     frame moves down with it.
 * Severity styling, chip icon and label, and the live region stay the shell's (PRT-010).
 *
 * World: participant (display).
 */
import { ALERT_BAR_TYPE_VAR, alertBarType } from './alertBarFit'
import { KIOSK_ALERT_BAR_SELECTOR as BAR } from './useNonInteractive'

export const SHELL_KIOSK_STYLES = `
html, body { overflow: hidden; }
${BAR}, ${BAR} * { cursor: none !important; pointer-events: none !important; }
${BAR} span, ${BAR} button {
  font-size: var(${ALERT_BAR_TYPE_VAR}, ${alertBarType(0)}) !important;
}
${BAR} [data-testid="pulse-alert-bar-details"] { display: none !important; }
`

/**
 * Added once the sign-in is over. The bar and the calm overlays (pause, EndEx, and the shield over
 * the bar) can no longer be trusted to be current, so they go: a cancelled emergency or a lifted
 * pause must not stay on the room's screen. The notice is left, with the shell's EXERCISE chip.
 *
 * The BREAK-FICTION overlay (CTL-024, a real-world message) is the exception and stays. "Over" can
 * be reached while the realtime connection is still open (two infrastructure 403s, or a hub that
 * outlives the session), so a live real-world message could still arrive; hiding one is unsafe,
 * while a stale one left up is a safe failure that a reload clears.
 */
export const SHELL_KIOSK_OVER_STYLES = `
${BAR},
[data-shell-layer="overlay"]:not([data-testid="pulse-overlay-break-fiction"]),
[data-testid="pulse-overlay-pause-alert-shield"] { display: none !important; }
`

/**
 * features/portal/kiosk/frame/shellKioskStyles.ts
 * ---------------------------------------------------------------------------
 * The document-level rules the display needs while the frame is mounted (story 18, #782),
 * rendered as a `<style>` so they leave with it:
 *   - no page scroll;
 *   - the shell's alert bar at display size (its inline sizes are 11-13px, hence `!important`)
 *     and without the pointer; "Details" is a pure control, so it is not drawn. The bar publishes
 *     its own height, so the frame moves down with it.
 * Severity styling, chip icon and label, and the live region stay the shell's (PRT-010).
 *
 * World: participant (display).
 */
import { KIOSK_TYPE } from './kioskTokens'
import { KIOSK_ALERT_BAR_SELECTOR as BAR } from './useNonInteractive'

export const SHELL_KIOSK_STYLES = `
html, body { overflow: hidden; }
${BAR}, ${BAR} * { cursor: none !important; pointer-events: none !important; }
${BAR} span, ${BAR} button { font-size: ${KIOSK_TYPE.base} !important; }
${BAR} [data-testid="pulse-alert-bar-details"] { display: none !important; }
`

/**
 * Added once the sign-in is over. Nothing in the shell can update any more, so neither the bar nor
 * an overlay (pause, EndEx, break-fiction, and the shield over the bar) can still be live: a
 * cancelled emergency or a lifted pause must not stay on the room's screen. The notice is all that
 * is left, with the shell's EXERCISE chip.
 */
export const SHELL_KIOSK_OVER_STYLES = `
${BAR},
[data-shell-layer="overlay"],
[data-testid="pulse-overlay-pause-alert-shield"] { display: none !important; }
`

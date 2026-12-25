/**
 * features/portal/kiosk/board/kioskTokens.ts
 * ---------------------------------------------------------------------------
 * The portal skin's KIOSK colours (story 19, #783; story 18's 7:1 rule). Fonts
 * come from the portal skin; colours are fixed here, because an exercise's
 * overrides are only held to AA (4.5:1) and a wall display needs 7:1. The one
 * brand colour that survives is the accent band, and only when its text clears
 * 7:1 on it; otherwise the portal's own station blue is used.
 *
 * Set as `--pulse-skin-*` custom properties on the board root, so the shared
 * primitives and the weather tile inside it pick them up. World: participant.
 */

import { contrastRatio, onColor, SKIN_CSS_VARS } from '@/features/channels'
import { portalTokens } from '../../skin'

/** WCAG 2.1 AAA body contrast, story 18's floor for the wall display. */
export const KIOSK_CONTRAST = 7

export const KIOSK_PALETTE = {
  bg: '#ffffff',
  surface: '#f3f5f9',
  text: '#14171f',
  rule: '#c5ccd8',
} as const

/** `accent` if its on-colour clears 7:1 on it, else the portal default. */
export function kioskAccent(accent: string): string {
  return contrastRatio(onColor(accent), accent) >= KIOSK_CONTRAST
    ? accent
    : portalTokens.palette.accent
}

export function kioskVars(accent: string): Readonly<Record<string, string>> {
  const band = kioskAccent(accent)
  return {
    [SKIN_CSS_VARS.bg]: KIOSK_PALETTE.bg,
    [SKIN_CSS_VARS.surface]: KIOSK_PALETTE.surface,
    [SKIN_CSS_VARS.text]: KIOSK_PALETTE.text,
    [SKIN_CSS_VARS.link]: KIOSK_PALETTE.text,
    [SKIN_CSS_VARS.rule]: KIOSK_PALETTE.rule,
    [SKIN_CSS_VARS.accent]: band,
    [SKIN_CSS_VARS.onAccent]: onColor(band),
  }
}

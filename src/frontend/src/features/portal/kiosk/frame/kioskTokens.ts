/**
 * features/portal/kiosk/frame/kioskTokens.ts
 * ---------------------------------------------------------------------------
 * The kiosk frame's OWN tokens (story 18, #782; NFR-001 "legible from the back of the room").
 * Fixed on purpose: an exercise's skin override (guaranteed only AA) cannot lower the frame's
 * 7:1. Derived from the portal skin's palette and face; never COBRA.
 *
 * Type: `max(floor, vw)`, where the `vw` term equals the floor at 1920 wide, so 1280x720 keeps
 * the floor and 3840x2160 doubles it.
 *
 * World: participant (display). Data only.
 */
import { portalTokens } from '../../skin/portalTokens'

export const KIOSK_COLORS = {
  bg: portalTokens.palette.bg,
  text: portalTokens.palette.text,
  bandBg: portalTokens.palette.accent,
  bandText: '#ffffff',
} as const

export const KIOSK_TYPE = {
  base: 'max(28px, 1.4584vw)',
  headline: 'max(56px, 2.9167vw)',
} as const

/** The CSS variables the frame publishes to its subtree. */
export const KIOSK_CSS_VARS: Readonly<Record<string, string>> = {
  '--kiosk-bg': KIOSK_COLORS.bg,
  '--kiosk-text': KIOSK_COLORS.text,
  '--kiosk-band-bg': KIOSK_COLORS.bandBg,
  '--kiosk-band-text': KIOSK_COLORS.bandText,
  '--kiosk-font-base': KIOSK_TYPE.base,
  '--kiosk-font-headline': KIOSK_TYPE.headline,
  '--kiosk-font-family': portalTokens.type.bodyFamily,
}

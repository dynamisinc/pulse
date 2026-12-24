/**
 * features/portal/kiosk/frame/types.ts
 * The kiosk frame's published contract (exercise-portal story 18, #782). Story 19 (the board)
 * renders as the frame's child. World: participant (display). Types only.
 */
import type { ReactNode } from 'react'

export interface KioskFrameProps {
  /**
   * What the screen shows. Mounted inside a clipped, non-interactive box that fills the viewport
   * below the alert bar; unmounted when the sign-in is over. It may size itself from the frame's
   * `--kiosk-*` CSS variables (`kioskTokens.ts`) and should fit its box (nothing scrolls).
   */
  readonly children: ReactNode
}

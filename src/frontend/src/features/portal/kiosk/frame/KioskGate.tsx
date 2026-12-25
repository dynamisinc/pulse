/**
 * features/portal/kiosk/frame/KioskGate.tsx
 * The switch wired at the `/portal` route (story 18, #782): the kiosk (frame around `kiosk`) for a
 * shared view-only session on `?display=1`, otherwise `children` untouched. World: participant.
 */
import type { ReactNode } from 'react'
import { KioskFrame } from './KioskFrame'
import { useKioskMode } from './useKioskMode'

export interface KioskGateProps {
  /** What the display shows. */
  readonly kiosk: ReactNode
  /** The ordinary page. */
  readonly children: ReactNode
}

export function KioskGate({ kiosk, children }: KioskGateProps) {
  return useKioskMode() ? <KioskFrame>{kiosk}</KioskFrame> : <>{children}</>
}

/**
 * features/press/shared/PressFrame.tsx
 * ---------------------------------------------------------------------------
 * The skinned ground of a press read page (press-room story 09): the outlet's `OutletSkinScope`
 * (wire-room plus the org's overrides) and one centred column. World: participant.
 */

import type { ReactNode } from 'react'
import { OutletSkinScope } from '@/features/channels/skin'
import '../skin'
import type { SkinnedOutlet } from './outlets'
import styles from './press.module.css'

export interface PressFrameProps {
  readonly outlet: SkinnedOutlet
  readonly children: ReactNode
}

export function PressFrame({ outlet, children }: PressFrameProps) {
  return (
    <OutletSkinScope outlet={outlet}>
      <div className={styles.ground}>
        <div className={styles.column}>{children}</div>
      </div>
    </OutletSkinScope>
  )
}

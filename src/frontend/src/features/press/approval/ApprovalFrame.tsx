/**
 * features/press/approval/ApprovalFrame.tsx
 * ---------------------------------------------------------------------------
 * The `wire-room` paper the approval pages sit on (press-room story 10; D4-007: the gate is the
 * wire's world, never staff chrome, C-1). World: participant.
 */

import type { ReactNode } from 'react'
import { OutletSkinScope } from '@/features/channels/skin'
import styles from './approval.module.css'

const WIRE_ROOM_OUTLET = { slug: 'wire-room', skinKey: 'wire-room', skinOverrides: null } as const

export function ApprovalFrame({ children }: { readonly children: ReactNode }) {
  return (
    <OutletSkinScope outlet={WIRE_ROOM_OUTLET}>
      <div className={styles.ground}>
        <div className={styles.column}>{children}</div>
      </div>
    </OutletSkinScope>
  )
}

/**
 * features/portal/alerts/WorldStateFrame.tsx
 * ---------------------------------------------------------------------------
 * The "the world just changed" frame around the portal page (exercise-portal
 * story 13, #777; D2-004 as amended by C-2). Mounted by story 17:
 *
 *   <PortalSkinScope>
 *     <WorldStateFrame>
 *       <PortalMasthead alertsEntry={<AlertsEntry />} />   (a `header`, DIRECT child)
 *       <PortalLayout ... />                               (a `main`, DIRECT child)
 *     </WorldStateFrame>
 *   </PortalSkinScope>
 *
 * The under-rule and the colour transition target those two direct children,
 * so an extra DOM wrapper around the masthead would lose the rule.
 *
 * It adds ONE element (the wrapper) and no words, roles, icons or live region.
 * The mood is colour only, so there is nothing for assistive tech to read;
 * severity is announced by the shell's alert bar (icon + label + text). The
 * wrapper is deliberately NOT `aria-hidden`: it holds the whole page.
 * It draws no alert bar (the shell hosts the one bar, PRT-010) and never
 * changes what its children render: content reacts to published content only.
 *
 * Must render inside `PortalSkinScope`, and under the exercise context and a
 * QueryClient (`useAlerts`). World: participant. CSS Module; no COBRA, no MUI.
 */

import type { CSSProperties, ReactNode } from 'react'
import { useSkin } from '@/features/channels'
import { usePortalWorldState } from './usePortalWorldState'
import { worldStateVars } from './worldState'
import styles from './worldState.module.css'

export interface WorldStateFrameProps {
  readonly children: ReactNode
}

export function WorldStateFrame({ children }: WorldStateFrameProps) {
  const { tokens } = useSkin()
  const state = usePortalWorldState()

  return (
    <div
      className={styles.frame}
      style={worldStateVars(tokens, state) as CSSProperties}
      data-world-state={state}
      data-testid="portal-world-state"
    >
      {children}
    </div>
  )
}

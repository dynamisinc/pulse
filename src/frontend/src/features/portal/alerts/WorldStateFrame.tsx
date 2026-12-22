/**
 * features/portal/alerts/WorldStateFrame.tsx
 * ---------------------------------------------------------------------------
 * The "the world just changed" frame around the portal page (exercise-portal
 * story 13, #777; D2-004 as amended by C-2). Mounted by story 17:
 *
 *   <PortalSkinScope>
 *     <WorldStateFrame masthead={<PortalMasthead alertsEntry={<AlertsEntry />} />}>
 *       <PortalLayout ... />
 *     </WorldStateFrame>
 *   </PortalSkinScope>
 *
 * The frame draws the masthead slot, then its own under-rule, then `children`,
 * so nothing depends on where the masthead or `main` sit in the DOM.
 *
 * It adds no words, roles, icons or live region. The mood is colour only; the
 * one element it adds beside the wrapper, the rule, is decorative and
 * `aria-hidden`. Severity is announced by the shell's alert bar (icon + label +
 * text). The wrapper is NOT `aria-hidden`: it holds the whole page.
 * It draws no alert bar (the shell hosts the one bar, PRT-010) and never
 * changes what its children render: content reacts to published content only.
 *
 * Must render inside `PortalSkinScope`, and under the exercise context and a
 * QueryClient (`useActiveAlerts`). World: participant. CSS Module; no COBRA, no MUI.
 */

import { useMemo, type CSSProperties, type ReactNode } from 'react'
import { useSkin } from '@/features/channels'
import { usePortalWorldState } from './usePortalWorldState'
import { worldStateVars } from './worldState'
import styles from './worldState.module.css'

export interface WorldStateFrameProps {
  /** The portal masthead; the under-rule is drawn directly below it. */
  readonly masthead: ReactNode
  readonly children: ReactNode
}

export function WorldStateFrame({ masthead, children }: WorldStateFrameProps) {
  const { tokens } = useSkin()
  const state = usePortalWorldState()
  const vars = useMemo(() => worldStateVars(tokens, state) as CSSProperties, [tokens, state])

  return (
    <div
      className={styles.frame}
      style={vars}
      data-world-state={state}
      data-testid="portal-world-state"
    >
      {masthead}
      <div className={styles.rule} aria-hidden="true" data-testid="portal-world-rule" />
      {children}
    </div>
  )
}

/**
 * features/press/PressChannel.tsx
 * ---------------------------------------------------------------------------
 * The Press channel's root element (press-room story 07; PRS-001, D4, D7-001): what the
 * shell's channel router mounts at `/press` once `index.ts` has registered it.
 *
 * WORLD AND SKINS. Participant. There is no channel-wide skin here: every press page mounts
 * its own `wire-room` `OutletSkinScope` (the composer and its states do), so the enablement
 * guard, the shell chrome and not-found keep the exercise brand. Nothing under `features/press`
 * imports `@/theme/*` (COBRA) or a MUI component.
 *
 * It owns the route views (`routes.tsx`) and focus: a path change moves focus to the page's
 * `h1` through the shell's `useChannelSwitchFocus`. Story 07 serves only `/press/compose`
 * and `/press/compose/:releaseId`; story 09 extends the table.
 *
 * `options` is a test seam only; the registered element passes none.
 */

import { useRef, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { useChannelSwitchFocus } from '@/features/participant-shell/channelRouter/useChannelSwitchFocus'
import { PressRouteView, type PressRouteViewProps } from './routes'

export interface PressChannelProps {
  readonly options?: Pick<PressRouteViewProps, 'compose'>
}

/** Pass-through: each page mounts its own skin. */
export function PressThemeScope({ children }: { readonly children: ReactNode }) {
  return <>{children}</>
}

export function PressChannel({ options }: PressChannelProps) {
  const { pathname } = useLocation()
  const scopeRef = useRef<HTMLDivElement>(null)
  useChannelSwitchFocus(scopeRef, pathname)
  return (
    <div ref={scopeRef} tabIndex={-1} data-press-channel style={{ outline: 'none' }}>
      <PressRouteView pathname={pathname} compose={options?.compose} />
    </div>
  )
}

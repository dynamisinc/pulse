/**
 * features/controller/portalSetup/PortalSetupRoute.tsx
 * ---------------------------------------------------------------------------
 * The route-level component of portal setup: the staff route registry mounts it at
 * `/staff/portal-setup`. STAFF world: `StaffShellFrame` mounts the COBRA theme, the navy header
 * and the toolstrip dock. No `ExerciseContextProvider` here (the one provider is hoisted in
 * `features/app-shell/routes.tsx`). The page is keyed by the exercise, so an exercise switch
 * starts from a clean form and never carries one exercise's draft into another (XC-001).
 *
 * "Preview as participant" (story 24) opens on the Portal; `PreviewSwap` keeps the page mounted
 * behind it, so unsaved input is still there on Exit.
 */

import { useExerciseContext } from '@/core/exerciseContext'
import { StaffShellFrame } from '@/features/staffShell/StaffShellFrame'
import { PreviewSwap } from '@/features/staffShell/components/PreviewSwap'
import { StaffHeader } from '@/features/staffShell/components/StaffHeader'
import { Toolstrip } from '@/features/staffShell/components/Toolstrip'
import { ToolstripProvider } from '@/features/staffShell/toolRegistry'
import { PreviewProvider, usePreview } from '@/features/staffShell/previewContext'
import { PortalSetup } from './PortalSetup'

function ScopedPortalSetup() {
  const { exerciseId } = useExerciseContext()
  // Keyed here, above the provider, so an exercise switch also closes a staged preview.
  return (
    <PreviewProvider key={exerciseId}>
      <StaffShellFrame header={<PortalSetupHeader />} toolstrip={<Toolstrip />}>
        <PreviewSwap defaultChannel="portal">
          <PortalSetup />
        </PreviewSwap>
      </StaffShellFrame>
    </PreviewProvider>
  )
}

function PortalSetupHeader() {
  const { active, toggle } = usePreview()
  return (
    <StaffHeader surfaceName="Portal setup" previewActive={active} onTogglePreview={toggle} />
  )
}

export function PortalSetupRoute() {
  return (
    <ToolstripProvider>
      <ScopedPortalSetup />
    </ToolstripProvider>
  )
}

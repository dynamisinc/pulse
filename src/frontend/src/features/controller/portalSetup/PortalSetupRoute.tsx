/**
 * features/controller/portalSetup/PortalSetupRoute.tsx
 * ---------------------------------------------------------------------------
 * The route-level component of portal setup: the staff route registry mounts it at
 * `/staff/portal-setup`. STAFF world: `StaffShellFrame` mounts the COBRA theme, the navy header
 * and the toolstrip dock. No `ExerciseContextProvider` here (the one provider is hoisted in
 * `features/app-shell/routes.tsx`). The page is keyed by the exercise, so an exercise switch
 * starts from a clean form and never carries one exercise's draft into another (XC-001).
 */

import { useExerciseContext } from '@/core/exerciseContext'
import { StaffShellFrame } from '@/features/staffShell/StaffShellFrame'
import { StaffHeader } from '@/features/staffShell/components/StaffHeader'
import { Toolstrip } from '@/features/staffShell/components/Toolstrip'
import { ToolstripProvider } from '@/features/staffShell/toolRegistry'
import { PortalSetup } from './PortalSetup'

function ScopedPortalSetup() {
  const { exerciseId } = useExerciseContext()
  return <PortalSetup key={exerciseId} />
}

export function PortalSetupRoute() {
  return (
    <ToolstripProvider>
      <StaffShellFrame header={<StaffHeader surfaceName="Portal setup" />} toolstrip={<Toolstrip />}>
        <ScopedPortalSetup />
      </StaffShellFrame>
    </ToolstripProvider>
  )
}

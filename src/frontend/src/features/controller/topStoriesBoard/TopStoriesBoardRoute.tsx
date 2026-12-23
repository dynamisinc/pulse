/**
 * features/controller/topStoriesBoard/TopStoriesBoardRoute.tsx
 * ---------------------------------------------------------------------------
 * The route-level component of the Top Stories board (exercise-portal story 22): the staff route
 * registry mounts it at `/staff/top-stories`. STAFF world: `StaffShellFrame` mounts the COBRA
 * theme, the navy header and the toolstrip dock. No `ExerciseContextProvider` here (the one
 * provider is hoisted in `features/app-shell/routes.tsx`).
 */

import { useExerciseContext } from '@/core/exerciseContext'
import { StaffShellFrame } from '@/features/staffShell/StaffShellFrame'
import { StaffHeader } from '@/features/staffShell/components/StaffHeader'
import { Toolstrip } from '@/features/staffShell/components/Toolstrip'
import { ToolstripProvider } from '@/features/staffShell/toolRegistry'
import { TopStoriesBoard } from './TopStoriesBoard'

export function TopStoriesBoardRoute() {
  // Keyed by exercise: an in-place switch must not carry a notice or a running command across.
  const { exerciseId } = useExerciseContext()
  return (
    <ToolstripProvider>
      <StaffShellFrame header={<StaffHeader surfaceName="Top Stories" />} toolstrip={<Toolstrip />}>
        <TopStoriesBoard key={exerciseId} />
      </StaffShellFrame>
    </ToolstripProvider>
  )
}

/**
 * features/controller/topStoriesBoard/TopStoriesBoardRoute.tsx
 * ---------------------------------------------------------------------------
 * The route-level component of the Top Stories board (exercise-portal story 22): the staff route
 * registry mounts it at `/staff/top-stories`. STAFF world: `StaffShellFrame` mounts the COBRA
 * theme, the navy header and the toolstrip dock. No `ExerciseContextProvider` here (the one
 * provider is hoisted in `features/app-shell/routes.tsx`). "Preview as participant"
 * (story 24) opens on the Portal; `PreviewSwap` keeps the board mounted behind it.
 */

import { useExerciseContext } from '@/core/exerciseContext'
import { StaffShellFrame } from '@/features/staffShell/StaffShellFrame'
import { PreviewSwap } from '@/features/staffShell/components/PreviewSwap'
import { StaffHeader } from '@/features/staffShell/components/StaffHeader'
import { Toolstrip } from '@/features/staffShell/components/Toolstrip'
import { ToolstripProvider } from '@/features/staffShell/toolRegistry'
import { PreviewProvider, usePreview } from '@/features/staffShell/previewContext'
import { TopStoriesBoard } from './TopStoriesBoard'

function TopStoriesHeader() {
  const { active, toggle } = usePreview()
  return <StaffHeader surfaceName="Top Stories" previewActive={active} onTogglePreview={toggle} />
}

export function TopStoriesBoardRoute() {
  // Keyed by exercise: an in-place switch must not carry a notice or a running command across.
  const { exerciseId } = useExerciseContext()
  return (
    <ToolstripProvider>
      <PreviewProvider key={exerciseId}>
        <StaffShellFrame header={<TopStoriesHeader />} toolstrip={<Toolstrip />}>
          <PreviewSwap defaultChannel="portal">
            <TopStoriesBoard />
          </PreviewSwap>
        </StaffShellFrame>
      </PreviewProvider>
    </ToolstripProvider>
  )
}

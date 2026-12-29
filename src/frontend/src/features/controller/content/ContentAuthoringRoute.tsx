/**
 * features/controller/content/ContentAuthoringRoute.tsx
 * ---------------------------------------------------------------------------
 * The route-level component of "Channel content" (story 17): the staff route registry mounts THIS
 * at `CONTENT_AUTHORING_ROUTE.path` (`/staff/content`). STAFF world: `StaffShellFrame` mounts the
 * COBRA theme boundary, the navy header and the toolstrip dock around `ContentAuthoringShell`.
 *
 * Modelled on `ParticipantAdminRoute`: NO `ExerciseContextProvider` here (CR-001: the one provider
 * is hoisted in `features/app-shell/routes.tsx`, and a nested one would miss an exercise switch);
 * a test that mounts this directly supplies the provider, a query client and a router.
 *
 * `./editors` is imported for its side effects: it is the one place kind editors register, so they
 * are loaded whenever this route is.
 *
 * `?preview={contentItemId}` (the run sheet's Preview link for a `content` inject) opens that
 * item's participant preview on arrival.
 * `?item={contentItemId}` (the weather timeline's Open) opens that item in its editor; a read-only
 * role gets the preview instead.
 */

import { useSearchParams } from 'react-router-dom'
import { StaffShellFrame } from '@/features/staffShell/StaffShellFrame'
import { StaffHeader } from '@/features/staffShell/components/StaffHeader'
import { Toolstrip } from '@/features/staffShell/components/Toolstrip'
import { ToolstripProvider } from '@/features/staffShell/toolRegistry'
import './editors'
import { ContentAuthoringShell } from './ContentAuthoringShell'
import { CONTENT_AUTHORING_ROUTE } from './routeMeta'

export function ContentAuthoringRoute() {
  const [params] = useSearchParams()
  return (
    <ToolstripProvider>
      <StaffShellFrame
        header={<StaffHeader surfaceName={CONTENT_AUTHORING_ROUTE.label} />}
        toolstrip={<Toolstrip />}
      >
        <ContentAuthoringShell
          initialPreviewId={params.get('preview')}
          initialItemId={params.get('item')}
        />
      </StaffShellFrame>
    </ToolstripProvider>
  )
}

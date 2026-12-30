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
 * `?new={kind}&at={scenario ISO}` (the weather timeline's "Add item at…") opens a new draft;
 * an optional `&zone={slug}` is the zone it starts on (`newDraftLink.ts`).
 *
 * The shell reads these once, when it mounts, so it is KEYED on them: a link or Back / Forward that
 * brings a different request while this route is showing starts it afresh. Going to the bare URL
 * is no request, so the shell is kept. Its own state changes leave the URL, and so the key, alone.
 */

import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { StaffShellFrame } from '@/features/staffShell/StaffShellFrame'
import { StaffHeader } from '@/features/staffShell/components/StaffHeader'
import { Toolstrip } from '@/features/staffShell/components/Toolstrip'
import { ToolstripProvider } from '@/features/staffShell/toolRegistry'
import './editors'
import { ActiveAlertsStrip } from '../alerts/ActiveAlertsStrip'
import { ContentAuthoringShell } from './ContentAuthoringShell'
import { readNewDraftLink } from './newDraftLink'
import { CONTENT_AUTHORING_ROUTE } from './routeMeta'

export function ContentAuthoringRoute() {
  const [params] = useSearchParams()
  const preview = params.get('preview')
  const item = params.get('item')
  const newKind = params.get('new')
  const at = params.get('at')
  // `zone` only qualifies a new-draft request: on its own it is no request at all.
  const zone = newKind === null && at === null ? null : params.get('zone')
  const requested = [preview, item, newKind, at, zone]
  const request = requested.every(value => value === null) ? null : JSON.stringify(requested)
  // The key moves only when a request ARRIVES (adjusted during render, so no stale frame).
  const [seen, setSeen] = useState({ request, key: 0 })
  if (seen.request !== request) {
    setSeen({ request, key: request === null ? seen.key : seen.key + 1 })
  }
  return (
    <ToolstripProvider>
      <StaffShellFrame
        header={<StaffHeader surfaceName={CONTENT_AUTHORING_ROUTE.label} />}
        toolstrip={<Toolstrip />}
      >
        <ActiveAlertsStrip />
        <ContentAuthoringShell
          key={seen.key}
          initialPreviewId={preview}
          initialItemId={item}
          initialNewDraft={readNewDraftLink(newKind, at, zone)}
        />
      </StaffShellFrame>
    </ToolstripProvider>
  )
}

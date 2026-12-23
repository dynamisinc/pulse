/**
 * features/portal/PortalChannel.tsx
 * ---------------------------------------------------------------------------
 * The Portal channel's root element (exercise-portal story 17, #781; PRT-001,
 * PRT-006, PRT-020/021, XC-004): what the shell's channel router mounts at
 * `/portal` once `index.ts` has registered it, behind the enablement guard.
 *
 * ROUTES (the channel owns every path below its prefix)
 *   /portal            the home page: skin > world-state frame > masthead
 *                      (with the alerts entry) > layout with the registered
 *                      modules in the server's order, then, when
 *                      `hasResources`, the Resources shelf's hairline link and
 *                      a page footer with the same link (story 15, D2-007)
 *   /portal/resources  the Resources shelf (`ResourcesPage`, which routes its
 *   and below          own `:resourceId`): OUTSIDE the skin, world-state frame
 *                      and masthead, because it is out of fiction. It reads
 *                      neither `GET /portal` nor emits `portal_view`
 *   anything else      the participant `ChannelNotFound`
 *
 * The compliance chrome, the one alert bar and the cross-channel nav are the
 * shell's; the portal adds none of them.
 *
 * WORLD AND SKIN. Participant. The registered `themeScope` is a pass-through
 * (the router renders it with no props, so a `PortalSkinScope` there would lose
 * the server's `skinOverrides`); the page mounts `PortalSkinScope` itself, once
 * it has the DTO. No `display=1` logic here: the kiosk gate is story 18's and
 * wraps this element.
 *
 * FOCUS AND TITLE. A path change inside the channel focuses the `h1`
 * (`useChannelSwitchFocus`, as News does); `useFocusOnSettle` follows it to the
 * real heading once the data lands. `document.title` is the masthead name. The
 * shelf focuses its own `h1` (also on a cold load) and names its own pages; both
 * aim at the same heading, and each title is restored when its view unmounts.
 */

import { useRef, type ReactNode, type RefObject } from 'react'
import { Route, Routes, useLocation } from 'react-router-dom'
import { ChannelNotFound, useChannelTitle } from '@/features/channels/routing'
import { useChannelSwitchFocus } from '@/features/participant-shell/channelRouter/useChannelSwitchFocus'
import { AlertsEntry, WorldStateFrame } from './alerts'
import type { PortalDto } from './contract'
import { useFocusOnSettle } from './hooks/useFocusOnSettle'
import { usePortal } from './hooks/usePortal'
import { usePortalViewTelemetry } from './hooks/usePortalViewTelemetry'
import { PortalLayout } from './layout'
import { PORTAL_FALLBACK_NAME, PortalMasthead } from './masthead'
import { PortalLoading, PortalUnavailable } from './PortalStates'
import { ResourcesLink, ResourcesPage } from './resources'
import { PortalSkinScope } from './skin'

/** Pass-through: the page mounts its own skin, with the server's overrides. */
export function PortalThemeScope({ children }: { readonly children: ReactNode }) {
  return <>{children}</>
}

function PortalPage({ portal }: { readonly portal: PortalDto }) {
  useChannelTitle(portal.masthead.name.trim() || PORTAL_FALLBACK_NAME)
  return (
    <PortalSkinScope skinOverrides={portal.skinOverrides}>
      <WorldStateFrame
        masthead={<PortalMasthead masthead={portal.masthead} alertsEntry={<AlertsEntry />} />}
      >
        <PortalLayout
          layoutKey={portal.layoutKey}
          modules={portal.modules}
          after={<ResourcesLink hasResources={portal.hasResources} />}
        />
        {portal.hasResources && (
          <footer>
            <ResourcesLink hasResources={portal.hasResources} placement="footer" />
          </footer>
        )}
      </WorldStateFrame>
    </PortalSkinScope>
  )
}

function PortalHome({ scopeRef }: { readonly scopeRef: RefObject<HTMLElement | null> }) {
  const { data, isError, refetch } = usePortal()
  usePortalViewTelemetry({ enabled: data !== undefined })
  const view = data !== undefined ? 'ready' : isError ? 'unavailable' : 'loading'
  useFocusOnSettle(scopeRef, view)

  // A page already on screen stays through a failed background refetch.
  if (data !== undefined) return <PortalPage portal={data} />
  if (isError) return <PortalUnavailable onRetry={() => { void refetch() }} />
  return <PortalLoading />
}

export function PortalChannel() {
  const { pathname } = useLocation()
  const scopeRef = useRef<HTMLDivElement>(null)
  useChannelSwitchFocus(scopeRef, pathname)

  return (
    <div ref={scopeRef} tabIndex={-1} data-portal-channel style={{ outline: 'none' }}>
      <Routes>
        <Route path="/portal" element={<PortalHome scopeRef={scopeRef} />} />
        <Route path="/portal/resources/*" element={<ResourcesPage />} />
        <Route path="*" element={<ChannelNotFound />} />
      </Routes>
    </div>
  )
}

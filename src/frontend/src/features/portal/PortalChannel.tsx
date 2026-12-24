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
 * KIOSK-LITE (story 18, #782). `/portal?display=1` under the shared view-only
 * login goes through `KioskGate` to `KioskPortalHome`: the same page without the
 * alerts entry, the Resources link or footer, and without `portal_view`. The
 * shelf routes redirect back to the display. Nobody else is affected.
 *
 * The compliance chrome, the one alert bar and the cross-channel nav are the
 * shell's; the portal adds none of them.
 *
 * WORLD AND SKIN. Participant. The registered `themeScope` is a pass-through
 * (the router renders it with no props, so a `PortalSkinScope` there would lose
 * the server's `skinOverrides`); the page mounts `PortalSkinScope` itself, once
 * it has the DTO. The `display=1` gate itself lives in `./kiosk/frame`.
 *
 * FOCUS AND TITLE. A path change inside the channel focuses the `h1`
 * (`useChannelSwitchFocus`, as News does); `useFocusOnSettle` follows it to the
 * real heading once the data lands. `document.title` is the masthead name. The
 * shelf focuses its own `h1` (also on a cold load) and names its own pages; both
 * aim at the same heading, and each title is restored when its view unmounts.
 */

import { useRef, type ReactNode, type RefObject } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { ChannelNotFound, useChannelTitle } from '@/features/channels/routing'
import { useChannelSwitchFocus } from '@/features/participant-shell/channelRouter/useChannelSwitchFocus'
import { AlertsEntry, WorldStateFrame } from './alerts'
import type { PortalDto } from './contract'
import { useFocusOnSettle } from './hooks/useFocusOnSettle'
import { usePortal } from './hooks/usePortal'
import { usePortalViewTelemetry } from './hooks/usePortalViewTelemetry'
import { KioskGate, useKioskMode, useRetryWithBackoff } from './kiosk/frame'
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

/** The normal page as the display shows it, until the board (story 19) replaces it. */
function KioskPortalPage({ portal }: { readonly portal: PortalDto }) {
  return (
    <PortalSkinScope skinOverrides={portal.skinOverrides}>
      <WorldStateFrame masthead={<PortalMasthead masthead={portal.masthead} />}>
        <PortalLayout layoutKey={portal.layoutKey} modules={portal.modules} />
      </WorldStateFrame>
    </PortalSkinScope>
  )
}

/** The display's read: no `portal_view`, no error screen or button; it retries by itself. */
function KioskPortalHome() {
  const { data, isError, errorUpdateCount, refetch } = usePortal()
  useChannelTitle(data?.masthead.name.trim() || PORTAL_FALLBACK_NAME)
  useRetryWithBackoff(
    isError && data === undefined, data !== undefined, errorUpdateCount, refetch,
  )

  if (data === undefined) return <PortalLoading />
  const kioskContent = <KioskPortalPage portal={data} />
  return kioskContent
}

/** The shelf is out of fiction and interactive: never on the display. */
function ShelfRoute() {
  return useKioskMode() ? <Navigate to="/portal?display=1" replace /> : <ResourcesPage />
}

export function PortalChannel() {
  const { pathname } = useLocation()
  const scopeRef = useRef<HTMLDivElement>(null)
  useChannelSwitchFocus(scopeRef, pathname)

  return (
    <div ref={scopeRef} tabIndex={-1} data-portal-channel style={{ outline: 'none' }}>
      <Routes>
        <Route
          path="/portal"
          element={(
            <KioskGate kiosk={<KioskPortalHome />}>
              <PortalHome scopeRef={scopeRef} />
            </KioskGate>
          )}
        />
        <Route path="/portal/resources/*" element={<ShelfRoute />} />
        <Route path="*" element={<ChannelNotFound />} />
      </Routes>
    </div>
  )
}

/**
 * features/staffShell/components/PreviewChannelHost.tsx
 * ---------------------------------------------------------------------------
 * The PARTICIPANT-WORLD half of "Preview as participant" (staff-shell story 04,
 * COR-041; demo-polish C6; exercise-portal story 24). It mounts a REAL
 * participant channel, the same component a participant gets (`<SocialChannel />`
 * or `<PortalChannel />`), inside the staff frame. `PreviewAsParticipant.tsx`
 * (the staff half: label strip, channel choice, Exit, neutral mat) renders this
 * and nothing else of the participant world.
 *
 * ## The composition (outermost first)
 *
 *   PreviewTelemetryMute       holds the participant telemetry mute while mounted
 *   > QueryClientProvider      a cache of the preview's own: every read is fresh
 *     > ReadOnlySessionScope   the surrounding session, narrowed to a read-only observer
 *       > ShellContextProvider { variant: 'preview', scenarioNow }
 *         > BrandThemeProvider the exercise's brand tokens
 *           > PreviewRouter    React Router in memory (see `../previewRouter.tsx`)
 *             > AlertBar       the shell's one alert bar, above either channel (PRT-010)
 *             > PortalChannel, or
 *               SocialBrandScope > MemorySocialNavigationProvider > SocialChannel
 *
 * Each layer is the one the participant app stacks, so the preview shows what a
 * participant sees, read through the same exercise-scoped data path (COR-001).
 * There is no second implementation of any participant surface here. The host is
 * keyed by channel in the stage, so switching the channel starts afresh.
 *
 * ## Why it cannot write (AC: "Read-only")
 * Three independent answers all say "no write":
 *  1. `variant: 'preview'`: composer, reply box, engagement buttons and the live
 *     "new posts" stream are absent, not disabled.
 *  2. `ReadOnlySessionScope`: the controls that ask the session see
 *     `isReadOnly: true` and no persona, so they are absent too.
 *  3. `PreviewTelemetryMute`: what the channels emit on their own (participant
 *     events, and the portal's `portal_view` / `portal_module_click` /
 *     `resource_view`) is dropped. Staff audit records are not.
 *
 * ## Why nothing moves the staff page
 * The channel's location lives in memory (`PreviewRouter`, and Social's memory
 * provider). Neither reads or writes `window.location` / `window.history`, and
 * the router stops every anchor activation from reaching the browser.
 *
 * ## The alert bar
 * `AlertBar` is `position: fixed`. Its slot here is sticky at the top of the
 * stage, is its own containing block (the transform) and reserves the bar's
 * published height, so it covers neither the channel nor any staff chrome. It
 * shares the preview's cache with the portal, so the two cannot disagree.
 *
 * ## Scenario time (COR-053)
 * Every participant-visible time here is scenario time; nothing reads the wall
 * clock.
 *
 * ## Two worlds (D0 §2, SHELL-CONTRACT §4)
 * World: PARTICIPANT. No COBRA (`@/theme/*`), no staff tokens and no MUI
 * (`previewStubTwoWorlds.test.ts` scans the source). The compliance chrome,
 * channel nav and pause / EndEx overlays of the participant shell are not mounted.
 */

import { useLayoutEffect, useMemo, useState } from 'react'
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { ReadOnlySessionScope } from '@/core/auth'
import { muteTelemetry } from '@/core/telemetry'
import { AlertBar } from '@/features/participant-shell/components/AlertBar/AlertBar'
import { BrandThemeProvider } from '@/features/participant-shell/BrandThemeProvider'
import {
  SHELL_ALERT_HEIGHT_VAR,
  SHELL_Z,
  ShellContextProvider,
  type ShellMountProps,
  type ShellVariant,
} from '@/features/participant-shell/mountContract'
import { PortalChannel } from '@/features/portal'
import { SocialChannel } from '@/features/social'
import { HOME_PATH } from '@/features/social/layout/socialNavigation'
import { MemorySocialNavigationProvider } from '@/features/social/layout/SocialNavigationProvider'
import { SocialBrandScope } from '@/features/social/theme/SocialBrandScope'
import type { PreviewChannel } from '../previewContext'
import { PreviewRouter, type PreviewRouterProps } from '../previewRouter'

/** The shell variant this host ALWAYS mounts the channel under (COR-041). */
const PREVIEW_VARIANT: ShellVariant = 'preview'

/** Where Social starts. A literal array so its identity is stable across renders. */
const INITIAL_ENTRIES: readonly string[] = [HOME_PATH]

const PORTAL_PATH = '/portal'

/** Keeps the alert bar at the top of the stage and reserves its height. */
const ALERT_SLOT_STYLE = {
  position: 'sticky',
  top: 0,
  zIndex: SHELL_Z.alertBar,
  height: `var(${SHELL_ALERT_HEIGHT_VAR}, 0px)`,
  // The containing block for the bar's `position: fixed`.
  transform: 'translateZ(0)',
} as const

/** The paths the preview's own router opens. */
function isPreviewPath(channel: PreviewChannel, pathname: string): boolean {
  // Social keeps its location in its own memory provider; the router only hosts it.
  if (channel === 'social') return false
  const path = pathname.toLowerCase()
  return path === PORTAL_PATH || path.startsWith(`${PORTAL_PATH}/`)
}

export interface PreviewChannelHostProps {
  /** The channel to show. Key the host by it: it is read once. */
  channel: PreviewChannel
  /** The scenario-time instant of the preview's moment (COR-053). */
  scenarioNow: Date
  /** A link the preview does not follow: an in-app path, or `null` for off-site. */
  onRefused: PreviewRouterProps['onRefused']
  /** Told on mount and on every change of page inside the preview. */
  onNavigated?: PreviewRouterProps['onNavigated']
}

/**
 * Holds the telemetry mute while mounted. A LAYOUT effect, and rendered as the FIRST
 * sibling, so it has taken effect before any later sibling's layout or passive
 * effects run (React runs effects in tree order, children before parents) -- the
 * channel's first `view` event is therefore already muted.
 */
function PreviewTelemetryMute() {
  useLayoutEffect(() => muteTelemetry(), [])
  return null
}

export function PreviewChannelHost({
  channel,
  scenarioNow,
  onRefused,
  onNavigated,
}: PreviewChannelHostProps) {
  // A new object only when the instant changes: the channel (and every memoized feed
  // row) must not re-render because the staff strip did.
  const mount = useMemo<ShellMountProps>(
    () => ({ variant: PREVIEW_VARIANT, scenarioNow }),
    [scenarioNow],
  )

  // The preview's own cache, with the app's defaults: everything is read again on opening, so
  // a save or a re-order made a moment ago shows.
  const staffClient = useQueryClient()
  const [previewClient] = useState(
    () => new QueryClient({ defaultOptions: staffClient.getDefaultOptions() }),
  )

  return (
    <>
      <PreviewTelemetryMute />
      <QueryClientProvider client={previewClient}>
        <ReadOnlySessionScope>
          <ShellContextProvider value={mount}>
            <BrandThemeProvider>
              <PreviewRouter
                initialPath={channel === 'portal' ? PORTAL_PATH : HOME_PATH}
                accepts={pathname => isPreviewPath(channel, pathname)}
                onRefused={onRefused}
                onNavigated={onNavigated}
              >
                <div data-testid="preview-alert-slot" style={ALERT_SLOT_STYLE}>
                  <AlertBar />
                </div>
                {channel === 'portal' ? (
                  <PortalChannel />
                ) : (
                  <SocialBrandScope>
                    <MemorySocialNavigationProvider initialEntries={INITIAL_ENTRIES}>
                      <SocialChannel />
                    </MemorySocialNavigationProvider>
                  </SocialBrandScope>
                )}
              </PreviewRouter>
            </BrandThemeProvider>
          </ShellContextProvider>
        </ReadOnlySessionScope>
      </QueryClientProvider>
    </>
  )
}

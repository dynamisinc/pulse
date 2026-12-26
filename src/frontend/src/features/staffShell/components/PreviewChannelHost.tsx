/**
 * features/staffShell/components/PreviewChannelHost.tsx
 * ---------------------------------------------------------------------------
 * The PARTICIPANT-WORLD half of "Preview as participant" (staff-shell story 04,
 * COR-041; demo-polish C6; exercise-portal story 24). It mounts a REAL
 * participant channel, the same component a participant gets (Social, Portal,
 * News, Weather or Press), inside the staff frame. `PreviewAsParticipant.tsx`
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
 *             > AlertBar       the shell's one alert bar, above every channel (PRT-010)
 *             > PreviewChannels the channel that owns the in-memory path
 *   PreviewTelemetryRelease    releases the mute, AFTER everything above has unmounted
 *
 * ## Following links (story 24, amended)
 * A link to another channel opens it here. A channel that this deployment hides,
 * or that the exercise has off, shows the participant not-found instead (and the
 * strip says why), except the channel the preview was opened on. Social runs on
 * the preview router too (`SocialNavigationProvider kind="memory"`), so one
 * history and one Back span every channel. `/alerts`, staff paths, Press compose
 * and off-site links are refused.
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
 * The location lives in memory (`PreviewRouter`). The router never reads or
 * writes `window.location` / `window.history`, and it stops every anchor
 * activation from reaching the browser. One channel part still touches history:
 * the media viewer pushes a same-address entry when it opens and pops it when it
 * closes (`social/components/media/useViewerHistory`).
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

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'react-router-dom'
import { ReadOnlySessionScope } from '@/core/auth'
import { isChannelOffered } from '@/core/config/offeredFeatures'
import { muteTelemetry } from '@/core/telemetry'
import {
  ChannelNotFound,
  ChannelPending,
  lazyChannel,
  useEnabledChannels,
} from '@/features/channels/routing'
import { AlertBar } from '@/features/participant-shell/components/AlertBar/AlertBar'
import { BrandThemeProvider } from '@/features/participant-shell/BrandThemeProvider'
import {
  SHELL_ALERT_HEIGHT_VAR,
  SHELL_Z,
  ShellContextProvider,
  type ShellMountProps,
  type ShellVariant,
} from '@/features/participant-shell/mountContract'
import { useChannelSwitchFocus } from '@/features/participant-shell/channelRouter/useChannelSwitchFocus'
import { matchPressRoute } from '@/features/press/routeTable'
import { SocialChannel } from '@/features/social'
import { HOME_PATH, matchSocialRoute } from '@/features/social/layout/socialNavigation'
import { SocialNavigationProvider } from '@/features/social/layout/SocialNavigationProvider'
import { SocialBrandScope } from '@/features/social/theme/SocialBrandScope'
import type { PreviewChannel } from '../previewContext'
import { PreviewRouter, type PreviewRouterProps } from '../previewRouter'

/** The shell variant this host ALWAYS mounts the channel under (COR-041). */
const PREVIEW_VARIANT: ShellVariant = 'preview'

const PORTAL_PATH = '/portal'

// The channels load on demand, as they do for participants, so they stay out of the staff
// chunk. Each comes from its component file, never its `index`: registering channels (and the
// press dev mock) is `App.tsx`'s job, and the lazy `index` files do not export the component.
// The portal's modules register themselves on import, so they load with it.
const PortalChannel = lazyChannel(async () => {
  const [{ PortalChannel: Channel }] = await Promise.all([
    import('@/features/portal/PortalChannel'),
    import('@/features/portal/modules'),
  ])
  return Channel
})
const NewsChannel = lazyChannel(() => import('@/features/news/NewsChannel').then(m => m.NewsChannel))
const WeatherChannel = lazyChannel(
  () => import('@/features/weather/WeatherChannel').then(m => m.WeatherChannel),
)
const PressChannel = lazyChannel(async () => {
  const [{ PressChannel: Channel }] = await Promise.all([
    import('@/features/press/PressChannel'),
    import('@/features/press/skin'),
  ])
  return Channel
})

/** A participant channel the preview can show, chosen or followed to. */
export type PreviewedChannelId = 'social' | 'portal' | 'news' | 'weather' | 'press'

/** What the preview is showing, and why participants could not open it. */
export interface PreviewedChannel {
  readonly id: PreviewedChannelId
  /** `hidden`: not offered in this deployment. `off`: disabled for the exercise. */
  readonly blocked: 'hidden' | 'off' | null
}

/** The channel that owns a path inside the preview, or `null` for one it does not open. */
function channelOfPath(pathname: string): PreviewedChannelId | null {
  const segment = (pathname.split('/')[1] ?? '').toLowerCase()
  // `/` is the landing entry, which is the portal (PRT-001).
  if (segment === '' || segment === 'portal') return 'portal'
  if (segment === 'news' || segment === 'weather') return segment
  if (segment === 'press') {
    // The PIO composer and approvals are not part of a participant preview.
    const { kind } = matchPressRoute(pathname)
    if (!isChannelOffered('press')) return 'press'
    return kind === 'wire' || kind === 'newsroom' || kind === 'release' ? 'press' : null
  }
  const social = matchSocialRoute(pathname)
  return social === 'alerts' || social === 'redirect' ? null : 'social'
}

/** Keeps the alert bar at the top of the stage and reserves its height. */
const ALERT_SLOT_STYLE = {
  position: 'sticky',
  top: 0,
  zIndex: SHELL_Z.alertBar,
  height: `var(${SHELL_ALERT_HEIGHT_VAR}, 0px)`,
  // The containing block for the bar's `position: fixed`.
  transform: 'translateZ(0)',
} as const

const acceptsPath = (pathname: string) => channelOfPath(pathname) !== null

export interface PreviewChannelHostProps {
  /** The channel to open on. Key the host by it: it is read once. */
  channel: PreviewChannel
  /** The scenario-time instant of the preview's moment (COR-053). */
  scenarioNow: Date
  /** A link the preview does not follow: an in-app path, or `null` for off-site. */
  onRefused: PreviewRouterProps['onRefused']
  /** Told on mount and on every change of page inside the preview. */
  onNavigated?: PreviewRouterProps['onNavigated']
  /** Told which channel is showing, on mount and on each change. */
  onChannel?: (channel: PreviewedChannel) => void
}

/** The mute's hold, shared by the two ends of the preview. */
class MuteHold {
  private free: (() => void) | undefined

  take(): void {
    this.free = muteTelemetry()
  }

  release(): void {
    this.free?.()
  }
}

/**
 * Takes the telemetry mute. A LAYOUT effect, rendered as the FIRST sibling, so it has taken
 * effect before any later sibling's effects run: the channel's first `view` is already muted.
 */
function PreviewTelemetryMute({ hold }: { readonly hold: MuteHold }) {
  useLayoutEffect(() => {
    hold.take()
  }, [hold])
  return null
}

/**
 * Releases it. A passive cleanup in the LAST sibling, so it runs after every cleanup in the
 * preview: an article reports its `content_dwell` as it unmounts, which must still be muted.
 */
function PreviewTelemetryRelease({ hold }: { readonly hold: MuteHold }) {
  useEffect(() => () => hold.release(), [hold])
  return null
}

interface PreviewChannelsProps {
  /** The channel the preview was opened on: shown even when off, as the strip says. */
  readonly home: PreviewChannel
  readonly onChannel?: (channel: PreviewedChannel) => void
}

/** Mounts the channel that owns the preview's in-memory path. */
function PreviewChannels({ home, onChannel }: PreviewChannelsProps) {
  const { pathname } = useLocation()
  const enabled = useEnabledChannels()
  // `/` is the landing entry: the portal when participants can open it, else Social (PRT-001).
  const toSocial = pathname === '/' && home === 'social'
    && (!isChannelOffered('portal') || (enabled.status === 'ready' && !enabled.isEnabled('portal')))
  const id = toSocial ? 'social' : channelOfPath(pathname) ?? home
  const followed = id !== home
  const hidden = followed && !isChannelOffered(id)
  const off = followed && !hidden && enabled.status === 'ready' && !enabled.isEnabled(id)
  // As `ChannelRoute` does: no not-found before the enabled set has a current answer.
  const pending = followed && !hidden
    && (enabled.status === 'loading' || (off && enabled.isRefreshing))
  const blocked = hidden ? 'hidden' : off && !pending ? 'off' : null

  useEffect(() => {
    onChannel?.({ id, blocked })
  }, [id, blocked, onChannel])

  // A change of channel moves focus to the new heading, as the participant router does.
  const scopeRef = useRef<HTMLDivElement>(null)
  useChannelSwitchFocus(scopeRef, id)

  let view: ReactNode
  if (blocked !== null) view = <ChannelNotFound />
  else if (pending) view = <ChannelPending />
  else if (id === 'portal') view = <PortalChannel />
  else if (id === 'news') view = <NewsChannel />
  else if (id === 'weather') view = <WeatherChannel />
  else if (id === 'press') view = <PressChannel />
  else {
    view = (
      <SocialBrandScope>
        <SocialNavigationProvider kind="memory">
          <SocialChannel />
        </SocialNavigationProvider>
      </SocialBrandScope>
    )
  }

  return (
    <div ref={scopeRef} tabIndex={-1} style={{ outline: 'none' }}>
      {view}
    </div>
  )
}

export function PreviewChannelHost({
  channel,
  scenarioNow,
  onRefused,
  onNavigated,
  onChannel,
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

  const [muteHold] = useState(() => new MuteHold())

  return (
    <>
      <PreviewTelemetryMute hold={muteHold} />
      <QueryClientProvider client={previewClient}>
        <ReadOnlySessionScope>
          <ShellContextProvider value={mount}>
            <BrandThemeProvider>
              <PreviewRouter
                initialPath={channel === 'portal' ? PORTAL_PATH : HOME_PATH}
                accepts={acceptsPath}
                onRefused={onRefused}
                onNavigated={onNavigated}
              >
                <div data-testid="preview-alert-slot" style={ALERT_SLOT_STYLE}>
                  <AlertBar />
                </div>
                <PreviewChannels home={channel} onChannel={onChannel} />
              </PreviewRouter>
            </BrandThemeProvider>
          </ShellContextProvider>
        </ReadOnlySessionScope>
      </QueryClientProvider>
      <PreviewTelemetryRelease hold={muteHold} />
    </>
  )
}

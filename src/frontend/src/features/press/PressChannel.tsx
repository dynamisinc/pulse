/**
 * features/press/PressChannel.tsx
 * ---------------------------------------------------------------------------
 * The Press channel's root element (press-room story 07; PRS-001, D4, D7-001): what the
 * shell's channel router mounts at `/press` once `index.ts` has registered it.
 *
 * WORLD AND SKINS. Participant. There is no channel-wide skin here: every press page mounts
 * its own `wire-room` `OutletSkinScope` (the composer and its states do), so the enablement
 * guard, the shell chrome and not-found keep the exercise brand. Nothing under `features/press`
 * imports `@/theme/*` (COBRA) or a MUI component.
 *
 * It owns the route views (`routes.tsx`) and focus: a path change moves focus to the page's
 * `h1` through the shell's `useChannelSwitchFocus` (see `routeTable.ts` for the pages).
 *
 * `options` is a test seam only; the registered element passes none.
 */

import { useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'
import { useChannelSwitchFocus } from '@/features/participant-shell/channelRouter/useChannelSwitchFocus'
import { PressRouteView, type PressRouteViewProps } from './routes'
import { ApprovalsDesk } from './approval/ApprovalsDesk'
import { DeskSinkContext, type DeskSink } from './approval/deskAnnounce'
import { matchPressRoute } from './routeTable'
import { WIRE_ROOM_SLUG } from './contract/vocabulary'
import { OuterThemeRoot } from './skin/OuterThemeRoot'
import { isAdoptionOfOwnDraft } from './pages/composePath'
import styles from './PressChannel.module.css'

export interface PressChannelProps {
  readonly options?: Pick<PressRouteViewProps, 'compose' | 'stream'>
}

/** Pass-through: each page mounts its own skin. */
export function PressThemeScope({ children }: { readonly children: ReactNode }) {
  return <>{children}</>
}

export function PressChannel({ options }: PressChannelProps) {
  const { pathname, state } = useLocation()
  const scopeRef = useRef<HTMLDivElement>(null)
  // The channel moves focus to the page heading when the PAGE changes. The first save of a new
  // release swaps /press/compose for /press/compose/{id}; that is the same sheet, so the focus
  // key holds (an "adopted draft" navigation) and focus stays where the PIO is typing.
  // Only the first save's own REPLACE counts (never a later Back / forward onto that entry, which
  // is a real arrival and moves focus): track the previous path to tell.
  // The key names the ARRIVAL, not the path (story 07 S-4): after an adoption the held key still
  // reads /press/compose, so a later "New release" there must get a different key.
  const navigationType = useNavigationType()
  const [track, setTrack] = useState({ path: pathname, arrival: 0, focusKey: `0:${pathname}` })
  if (track.path !== pathname) {
    const adopted = isAdoptionOfOwnDraft(navigationType, track.path, { pathname, state })
    const arrival = track.arrival + 1
    setTrack(adopted
      ? { ...track, path: pathname }
      : { path: pathname, arrival, focusKey: `${arrival}:${pathname}` })
  }
  const { focusKey } = track
  useChannelSwitchFocus(scopeRef, focusKey)
  const match = matchPressRoute(pathname)
  // `/press/wire-room` is the wire under its own slug.
  const onWire = match.kind === 'wire'
    || (match.kind === 'newsroom' && match.outletSlug === WIRE_ROOM_SLUG)
  const [sink, setSink] = useState<DeskSink | null>(null)
  return (
    <OuterThemeRoot>
      <div ref={scopeRef} tabIndex={-1} data-press-channel className={styles.channel}>
        <ApprovalsDesk
          // The wire carries the badge in its header and returned releases in its list.
          hidden={onWire || match.kind === 'approvals' || match.kind === 'approvalReview'}
          // Allow-list: the wire and newsroom lists announce their own arrivals.
          silent={!['compose', 'approvals', 'approvalReview', 'release'].includes(match.kind)}
          openReleaseId={match.kind === 'compose' ? match.releaseId : null}
          sink={sink}
        />
        <DeskSinkContext.Provider value={setSink}>
          <PressRouteView
            pathname={pathname}
            compose={options?.compose}
            stream={options?.stream}
          />
        </DeskSinkContext.Provider>
      </div>
    </OuterThemeRoot>
  )
}

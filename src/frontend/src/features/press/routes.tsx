/**
 * features/press/routes.tsx
 * ---------------------------------------------------------------------------
 * The press route VIEWS (press-room story 07): which container renders for a pathname, by the
 * table in `routeTable.ts`. Story 07 mounts the composer routes only; story 09 adds the wire,
 * the org newsrooms and the release page here and in the table. Anything else is the participant
 * `ChannelNotFound` (the channel owns every path under `/press`, FC-4).
 *
 * World: participant. No COBRA, no MUI.
 */

import { ChannelNotFound } from '@/features/channels'
import { ApprovalInbox } from './approval/ApprovalInbox'
import { ApprovalReview } from './approval/ApprovalReview'
import { ComposeContainer, type ComposeContainerProps } from './pages/ComposeContainer'
import { matchPressRoute } from './routeTable'

export interface PressRouteViewProps {
  readonly pathname: string
  /** Test seams, passed to the compose container. */
  readonly compose?: Pick<ComposeContainerProps, 'slots' | 'debounceMs'>
}

export function PressRouteView({ pathname, compose }: PressRouteViewProps) {
  const match = matchPressRoute(pathname)
  switch (match.kind) {
    case 'compose':
      return <ComposeContainer releaseId={match.releaseId} {...(compose ?? {})} />
    case 'approvals':
      return <ApprovalInbox />
    case 'approvalReview':
      return <ApprovalReview releaseId={match.releaseId} />
    case 'unknown':
      return <ChannelNotFound />
  }
}

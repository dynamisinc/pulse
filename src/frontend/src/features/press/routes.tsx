/**
 * features/press/routes.tsx
 * ---------------------------------------------------------------------------
 * The press route VIEWS (press-room story 07): which container renders for a pathname, by the
 * table in `routeTable.ts`. Story 07 mounted the composer routes; story 09 added the wire,
 * the org newsrooms and the release page. Anything else is the participant
 * `ChannelNotFound` (the channel owns every path under `/press`, FC-4).
 *
 * World: participant. No COBRA, no MUI.
 */

import { useExerciseContext } from '@/core/exerciseContext'
import { ChannelNotFound, type UseContentListOptions } from '@/features/channels'
import { ApprovalInbox } from './approval/ApprovalInbox'
import { ApprovalReview } from './approval/ApprovalReview'
import { ReviseContainer } from './composer/revise/ReviseContainer'
import { NewsroomContainer } from './newsroom/NewsroomContainer'
import { ReleaseContainer } from './release/ReleaseContainer'
import { WireContainer } from './wire/WireContainer'
import { ComposeContainer, type ComposeContainerProps } from './pages/ComposeContainer'
import { matchPressRoute } from './routeTable'

export interface PressRouteViewProps {
  readonly pathname: string
  /** Test seam: an injected stream connection for the read pages. */
  readonly stream?: UseContentListOptions['stream']
  /** Test seams, passed to the compose container. */
  readonly compose?: Pick<ComposeContainerProps, 'slots' | 'debounceMs'>
}

export function PressRouteView({ pathname, compose, stream }: PressRouteViewProps) {
  const match = matchPressRoute(pathname)
  // The exercise id is a React KEY only (never a URL): a switch starts the read pages clean.
  const { exerciseId } = useExerciseContext()
  switch (match.kind) {
    case 'wire':
      return <WireContainer key={exerciseId} stream={stream} />
    case 'newsroom':
      return (
        <NewsroomContainer
          key={`${exerciseId}/${match.outletSlug}`}
          outletSlug={match.outletSlug}
          stream={stream}
        />
      )
    case 'release':
      return (
        <ReleaseContainer
          key={`${exerciseId}/${match.outletSlug}/${match.contentSlug}`}
          outletSlug={match.outletSlug}
          contentSlug={match.contentSlug}
          stream={stream}
        />
      )
    case 'compose':
      return <ComposeContainer releaseId={match.releaseId} {...(compose ?? {})} />
    case 'revise':
      return <ReviseContainer key={`${exerciseId}/${match.releaseId}`} releaseId={match.releaseId} />
    case 'approvals':
      return <ApprovalInbox />
    case 'approvalReview':
      return <ApprovalReview releaseId={match.releaseId} />
    case 'unknown':
      return <ChannelNotFound />
  }
}

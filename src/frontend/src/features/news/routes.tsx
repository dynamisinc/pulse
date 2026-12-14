/**
 * features/news/routes.tsx
 * ---------------------------------------------------------------------------
 * The news route table (news-network 02; NWS-011, NWS-015, NWS-003): the four paths under the
 * channel's `/news` prefix, and the view each one renders.
 *
 *   /news                                  outlet index
 *   /news/:outletSlug                      outlet home            (story 15)
 *   /news/:outletSlug/section/:category    section page           (story 16)
 *   /news/:outletSlug/:contentSlug         article permalink      (story 04)
 *
 * MATCHING IS BY SEGMENT COUNT. Three segments after `/news` is an article, four is a section
 * (and only when the middle one is `section`); no slug is reserved, so an article slugged
 * `section` is `/news/:outletSlug/section`, three segments, and resolves as an article.
 *
 * It is matched with `matchRoutes` against the router's location rather than a nested
 * `<Routes>`: the channel element is mounted by the shell's channel router inside a catch-all
 * route, and this keeps the table independent of what route context it is mounted under.
 * Params come back decoded; matching is case-insensitive, like the router's.
 *
 * SECTION ROUTE (story 16). `SectionContainer` resolves the decoded `:category` against the
 * outlet's configured categories; a section the outlet does not configure is the same
 * `ChannelNotFound` as an unknown outlet. The masthead's section nav and each home category
 * block link here (`newsSectionPath`).
 *
 * Anything else (five or more segments, a bad path) is the same `ChannelNotFound`.
 *
 * World: participant. No COBRA, no MUI.
 */

import { useExerciseContext } from '@/core/exerciseContext'
import { ChannelNotFound } from '@/features/channels'
import {
  ArticleContainer,
  OutletHomeContainer,
  OutletIndexContainer,
  SectionContainer,
  type ArticleContainerProps,
} from './containers'
import { matchNewsRoute } from './routeTable'

export interface NewsRouteViewProps {
  readonly pathname: string
  /** Test seams, passed to the containers. */
  readonly stream?: ArticleContainerProps['stream']
  readonly useViewTelemetry?: ArticleContainerProps['useViewTelemetry']
}

/** The view for `pathname`. Each container is keyed by its own params: no state crosses routes. */
export function NewsRouteView({ pathname, stream, useViewTelemetry }: NewsRouteViewProps) {
  const match = matchNewsRoute(pathname)
  // The exercise id is a React KEY only (never a URL): an exercise switch remounts the home or
  // section, so its "already shown" baseline can never carry over to the new exercise's list.
  const { exerciseId } = useExerciseContext()
  switch (match.kind) {
    case 'index':
      return <OutletIndexContainer />
    case 'home':
      return (
        <OutletHomeContainer key={`${exerciseId}/${match.outletSlug}`} outletSlug={match.outletSlug} stream={stream} />
      )
    case 'article':
      return (
        <ArticleContainer
          key={`${exerciseId}/${match.outletSlug}/${match.contentSlug}`}
          outletSlug={match.outletSlug}
          contentSlug={match.contentSlug}
          stream={stream}
          useViewTelemetry={useViewTelemetry}
        />
      )
    case 'section':
      return (
        <SectionContainer
          key={`${exerciseId}/${match.outletSlug}/section/${match.category}`}
          outletSlug={match.outletSlug}
          section={match.category}
          stream={stream}
        />
      )
    case 'unknown':
      return <ChannelNotFound />
  }
}

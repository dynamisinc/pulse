/**
 * features/controller/content/ContentInjectLine.tsx
 * ---------------------------------------------------------------------------
 * What a run-sheet row shows for a `content` inject (story 17 AC "Attach to inject"): the item's
 * CHANNEL, OUTLET and HEADLINE, and a Preview link. STAFF world. `RunSheetRow` renders it, as its
 * one touch for the `content` kind, when `contentItemIdOf(item)` finds an id.
 *
 * The inject kind `content` and its `contentItemId` come from story 16, which is not built yet, so
 * `contentItemIdOf` reads them defensively off the row WITHOUT widening the
 * frozen inject wire type:
 * today it never finds one and the line never renders; the moment story 16's server sends a
 * `content` inject, the line appears with no further change here.
 *
 * The Preview link goes to the authoring surface with `?preview={id}`. Inside a router it is a
 * client-side link (the console keeps its state); outside one it is a plain anchor.
 */

import { Link, useInRouterContext } from 'react-router-dom'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faEye, faNewspaper } from '@fortawesome/free-solid-svg-icons'
import { CHANNEL_LABELS } from './contentVocabulary'
import { CONTENT_AUTHORING_ROUTE } from './routeMeta'
import { useContentItem } from './useContentData'

export interface ContentInjectLineProps {
  readonly contentItemId: string
}

const linkSx = { color: 'inherit', fontWeight: 700, textDecoration: 'underline' } as const

export function ContentInjectLine({ contentItemId }: ContentInjectLineProps) {
  const inRouter = useInRouterContext()
  const { data } = useContentItem(contentItemId)
  const href = `${CONTENT_AUTHORING_ROUTE.path}?preview=${encodeURIComponent(contentItemId)}`

  return (
    <Box
      data-testid="row-content-line"
      sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', minWidth: 0, fontSize: 12 }}
    >
      <FontAwesomeIcon icon={faNewspaper} aria-hidden="true" />
      {data ? (
        <>
          <span data-testid="row-content-channel">{CHANNEL_LABELS[data.channelId]}</span>
          <span aria-hidden="true">·</span>
          <span data-testid="row-content-outlet">{data.outlet.name}</span>
          <span aria-hidden="true">·</span>
          <Box component="span" data-testid="row-content-headline" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>
            {data.headline}
          </Box>
        </>
      ) : (
        <span>Content item</span>
      )}
      {inRouter ? (
        <Box component={Link} to={href} data-testid="row-content-preview" sx={linkSx}>
          <FontAwesomeIcon icon={faEye} aria-hidden="true" /> Preview
        </Box>
      ) : (
        <Box component="a" href={href} data-testid="row-content-preview" sx={linkSx}>
          <FontAwesomeIcon icon={faEye} aria-hidden="true" /> Preview
        </Box>
      )}
    </Box>
  )
}

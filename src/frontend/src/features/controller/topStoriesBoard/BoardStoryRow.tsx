/**
 * features/controller/topStoriesBoard/BoardStoryRow.tsx
 * ---------------------------------------------------------------------------
 * One story on the board (exercise-portal story 22, #785). STAFF world: COBRA, FontAwesome.
 *
 * Every state is TEXT + ICON (NFR-001): the lead, the rank, the publish status (F17's
 * `ContentStatusChip`), the staff-only `background` tag (read-only here; F17 edits it) and why a
 * story is not reaching participants. Time is dual (scenario + wall), the staff convention.
 * `featuredRank` and `background` are staff-only and never cross to a participant surface.
 */

import type { ReactNode } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import {
  faEyeSlash,
  faLayerGroup,
  faStar,
  faThumbtack,
} from '@fortawesome/free-solid-svg-icons'
import type { ChannelContentStaffDto } from '@/features/channels/contract'
import { ContentStatusChip } from '../content/ContentStatusChip'
import { ScenarioWallPair } from '../content/ScenarioWallPair'

function Tag({ icon, testId, children }: {
  readonly icon: IconDefinition
  readonly testId: string
  readonly children: ReactNode
}) {
  return (
    <Box
      component="span"
      data-testid={testId}
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 0.5,
        px: 0.875,
        fontSize: 12,
        fontWeight: 700,
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: '999px',
        whiteSpace: 'nowrap',
      }}
    >
      <FontAwesomeIcon icon={icon} aria-hidden="true" />
      {children}
    </Box>
  )
}

export interface BoardStoryRowProps {
  readonly item: ChannelContentStaffDto
  readonly testId: string
  readonly isLead?: boolean
  /** Why participants do not get this story, in words. */
  readonly hiddenReason?: string | null
  /** The row's buttons (absent for a non-controller). */
  readonly actions?: ReactNode
}

export function BoardStoryRow({
  item,
  testId,
  isLead = false,
  hiddenReason = null,
  actions,
}: BoardStoryRowProps) {
  return (
    <Box
      component="li"
      data-testid={testId}
      data-item-id={item.id}
      sx={{
        border: '1px solid',
        borderColor: isLead ? 'primary.main' : 'divider',
        borderRadius: '8px',
        bgcolor: 'background.paper',
        p: 1.25,
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        flexWrap: 'wrap',
      }}
    >
      <Box sx={{ flex: '1 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          {isLead ? <Tag icon={faStar} testId="board-lead">Lead</Tag> : null}
          {item.featuredRank !== null ? (
            <Tag icon={faThumbtack} testId="board-rank">{`Rank ${item.featuredRank}`}</Tag>
          ) : null}
          <ContentStatusChip status={item.status} />
          {item.background ? (
            <Tag icon={faLayerGroup} testId="board-background">Background</Tag>
          ) : null}
          {hiddenReason !== null ? (
            <Tag icon={faEyeSlash} testId="board-hidden">{hiddenReason}</Tag>
          ) : null}
        </Box>
        <Box data-testid="board-headline" sx={{ fontSize: 14, fontWeight: 700, overflowWrap: 'anywhere' }}>
          {item.headline}
        </Box>
        <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', fontSize: 12, color: 'text.secondary' }}>
          <span>{item.outlet.name}</span>
          {item.publishedScenarioTime !== null ? (
            <ScenarioWallPair
              scenarioTime={item.publishedScenarioTime}
              wall={item.publishedWallClock}
            />
          ) : null}
        </Box>
      </Box>
      {actions ? <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>{actions}</Box> : null}
    </Box>
  )
}

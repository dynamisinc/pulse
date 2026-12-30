/**
 * features/weather/staff/timeline/TimelineRow.tsx
 * ---------------------------------------------------------------------------
 * One row of the staff weather timeline (weather story 12). STAFF world: COBRA buttons (through
 * `ContentButton`), FontAwesome, `sx`-only. Every status, state and flag is icon + words, never
 * colour alone (NFR-001).
 *
 * The row does not edit anything. "Open" goes to Channel content (`?item={id}` for a controller,
 * `?preview={id}` for a read-only role). A controller's published product also offers story 11's
 * `FollowUpActions`; it needs the whole item, which is read by id only while expanded.
 */

import { useId, useState, type KeyboardEvent } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faArrowUpRightFromSquare,
  faCircleExclamation,
  faEye,
  faReply,
  faShuffle,
} from '@fortawesome/free-solid-svg-icons'
import { formatScenarioTime } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ChannelContentStaffDto } from '@/features/channels/contract'
import { ContentButton } from '@/features/controller/content/ContentButton'
import { ContentStatusChip } from '@/features/controller/content/ContentStatusChip'
import { ScenarioWallPair } from '@/features/controller/content/ScenarioWallPair'
import { scheduleFailureOf } from '@/features/controller/content/scheduleFailure'
import { useContentItem } from '@/features/controller/content/useContentData'
import type { WeatherTimelineItemDto } from '../../contract/timeline'
import { FollowUpActions } from '../components/FollowUpActions'
import { humanize } from '../model/lookups'
import { FLAG_WORDS, stateOf, typeOf, type Labelled } from './timelineModel'

export interface TimelineRowProps {
  readonly item: WeatherTimelineItemDto
  /** The words for `item.supersededBy`, or null. */
  readonly superseded: string | null
  readonly canControl: boolean
  /** Opens an item in Channel content (the editor, or the preview for a read-only role). */
  readonly onOpen: (id: string) => void
  /** A follow-up draft was created: re-read the list. */
  readonly onChanged: () => void
}

function Chip({ label, icon, testId }: Labelled & { readonly testId: string }) {
  return (
    <Box
      component="span"
      data-testid={testId}
      sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, fontSize: 12, fontWeight: 700, border: '1px solid', borderColor: 'divider', borderRadius: '999px', px: 0.875 }}
    >
      <FontAwesomeIcon icon={icon} aria-hidden="true" />
      {label}
    </Box>
  )
}

function FollowUp({ id, onOpen, onChanged }: Pick<TimelineRowProps, 'onOpen' | 'onChanged'> & { readonly id: string }) {
  const query = useContentItem(id)
  const [draft, setDraft] = useState<ChannelContentStaffDto | null>(null)
  if (query.data === undefined) {
    return (
      <Box role={query.isError ? 'alert' : undefined} sx={{ fontSize: 13 }}>
        {query.isError ? 'This product could not be read. Try again in a moment.' : 'Loading…'}
      </Box>
    )
  }
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, alignItems: 'flex-start' }}>
      <FollowUpActions
        item={query.data}
        readOnly={false}
        nextStep="Select Open draft, then publish it."
        onDraftCreated={created => {
          setDraft(created)
          onChanged()
        }}
      />
      {draft !== null ? (
        <ContentButton
          kind="primary"
          icon={faArrowUpRightFromSquare}
          label="Open draft"
          ariaLabel={`Open draft ${draft.headline}`}
          testId="timeline-open-draft"
          onClick={() => onOpen(draft.id)}
        />
      ) : null}
    </Box>
  )
}

export function TimelineRow({ item, superseded, canControl, onOpen, onChanged }: TimelineRowProps) {
  const { timeZone } = useExerciseContext()
  const headlineId = useId()
  const [followUp, setFollowUp] = useState(false)
  const failure = scheduleFailureOf(item)
  const type = typeOf(item)
  const offersFollowUp = canControl && item.kind === 'weather_product' && item.status === 'published'

  const onKeyDown = (event: KeyboardEvent<HTMLLIElement>): void => {
    if (event.key !== 'Enter' || event.target !== event.currentTarget) return
    event.preventDefault()
    onOpen(item.id)
  }

  return (
    <Box
      component="li"
      tabIndex={0}
      aria-labelledby={headlineId}
      onKeyDown={onKeyDown}
      data-testid="timeline-row"
      data-timeline-row=""
      data-item-id={item.id}
      sx={{
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: '8px',
        bgcolor: 'background.paper',
        p: 1.25,
        display: 'flex',
        flexDirection: 'column',
        gap: 0.75,
        '&:focus-visible': { outline: '3px solid', outlineColor: 'primary.main', outlineOffset: '2px' },
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', minWidth: 0 }}>
        <Chip {...type} testId="timeline-type" />
        {item.hazard !== null ? (
          <Box component="span" data-testid="timeline-hazard" sx={{ fontSize: 12, color: 'text.secondary' }}>
            {humanize(item.hazard)}
          </Box>
        ) : null}
        <Box component="span" id={headlineId} data-testid="timeline-headline" sx={{ fontSize: 14, fontWeight: 700, flex: '1 1 200px', minWidth: 0, overflowWrap: 'anywhere' }}>
          {item.headline}
        </Box>
        <ContentStatusChip status={item.status} />
        {item.state !== null ? <Chip {...stateOf(item.state)} testId="timeline-state" /> : null}
      </Box>

      <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', alignItems: 'center', fontSize: 12, color: 'text.secondary' }}>
        {item.scenarioTime !== null
          ? <ScenarioWallPair scenarioTime={item.scenarioTime} testId="timeline-time" />
          : <span data-testid="timeline-untimed">No time set</span>}
        {superseded !== null ? (
          <Box component="span" data-testid="timeline-superseded" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center' }}>
            <FontAwesomeIcon icon={faShuffle} aria-hidden="true" />
            {superseded}
          </Box>
        ) : null}
        {item.flags.map(flag => <Chip key={flag} {...FLAG_WORDS[flag]} testId={`timeline-flag-${flag}`} />)}
      </Box>

      {item.lastError !== null ? (
        <Box data-testid="timeline-last-error" sx={{ display: 'flex', gap: 0.75, alignItems: 'flex-start', fontSize: 13, overflowWrap: 'anywhere' }}>
          <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" style={{ marginTop: 3 }} />
          <span>
            <strong>Didn&apos;t publish.</strong>
            {' '}
            {failure?.scheduledFor
              ? `It was scheduled for ${formatScenarioTime(failure.scheduledFor, timeZone)} scenario time. `
              : ''}
            {`Reason at that time: ${failure?.reason ?? item.lastError}`}
          </span>
        </Box>
      ) : null}

      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
        <ContentButton
          icon={canControl ? faArrowUpRightFromSquare : faEye}
          label={canControl ? 'Open' : 'Preview'}
          ariaLabel={`${canControl ? 'Open' : 'Preview'} ${item.headline}`}
          testId="timeline-open"
          onClick={() => onOpen(item.id)}
        />
        {offersFollowUp ? (
          <ContentButton
            icon={faReply}
            label={followUp ? 'Hide follow-up' : 'Follow up'}
            ariaLabel={`${followUp ? 'Hide follow-up' : 'Follow up'} for ${item.headline}`}
            testId="timeline-follow-up"
            onClick={() => setFollowUp(open => !open)}
          />
        ) : null}
      </Box>
      {offersFollowUp && followUp
        ? <FollowUp id={item.id} onOpen={onOpen} onChanged={onChanged} />
        : null}
    </Box>
  )
}

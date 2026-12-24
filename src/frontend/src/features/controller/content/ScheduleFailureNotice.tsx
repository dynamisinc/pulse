/**
 * features/controller/content/ScheduleFailureNotice.tsx
 * ---------------------------------------------------------------------------
 * "Didn't publish": tells staff that a Draft was scheduled, for which scenario time, and why it
 * didn't go out (#1008). STAFF world, used by the list row and the editor. Renders nothing for any
 * other item, so callers mount it unconditionally.
 *
 * The server keeps the reason until the item is scheduled again or published, even after staff fix
 * the cause, so the notice words it as the reason AT THAT TIME.
 *
 * NOT COLOUR-ONLY (NFR-001): an icon plus the words "Didn't publish". It is ordinary text, not a
 * live region: the list polls, and one announcement per row would drown a screen reader.
 */

import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { formatScenarioTime } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ChannelContentStaffDto } from '@/features/channels/contract'
import { scheduleFailureOf } from './scheduleFailure'

export interface ScheduleFailureNoticeProps {
  readonly item: ChannelContentStaffDto | null
}

export function ScheduleFailureNotice({ item }: ScheduleFailureNoticeProps) {
  const { timeZone } = useExerciseContext()
  const failure = item ? scheduleFailureOf(item) : null
  if (failure === null) return null
  return (
    <Box
      data-testid="schedule-failure-notice"
      sx={{
        display: 'flex',
        gap: 1,
        alignItems: 'flex-start',
        fontSize: 13,
        color: 'text.primary',
        bgcolor: 'notifications.warning',
        border: '1px solid',
        borderColor: 'notifications.warningText',
        borderRadius: '6px',
        px: 1,
        py: 0.75,
      }}
    >
      <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" style={{ marginTop: 3 }} />
      <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        <strong>Didn&apos;t publish.</strong>
        {' '}
        {failure.scheduledFor !== null ? (
          <>
            It was scheduled for
            {' '}
            <time dateTime={failure.scheduledFor}>
              {formatScenarioTime(failure.scheduledFor, timeZone)}
            </time>
            {' scenario time. '}
          </>
        ) : 'It was scheduled, but is a draft again. '}
        {`Reason at that time: ${failure.reason}`}
      </Box>
    </Box>
  )
}

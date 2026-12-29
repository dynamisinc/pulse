/**
 * features/weather/staff/components/FollowUpActions.tsx
 * ---------------------------------------------------------------------------
 * "Upgrade to warning", "Update" and "Cancel" on a PUBLISHED weather product (weather-source
 * story 11 AC "Follow-up actions"; story 05's issue-update helper). STAFF world.
 *
 * Each button calls the helper (`useIssueUpdate`), which creates a pre-filled DRAFT and returns it;
 * nothing publishes. An action that cannot apply is ABSENT, not disabled with no reason
 * (`availableFollowUps`); when none applies a single line says why. A read-only viewer sees no
 * mutating control at all.
 *
 * OPENING THE DRAFT. This component reports the new draft through `onDraftCreated`; whoever hosts
 * it decides how to open it. Inside the F17 shell the product editor passes none, and the outcome
 * line names the draft and where it is (Channel content, status Draft). Story 12's timeline panel
 * hosts this component with its own opener, which uses Channel content's `?item={id}` deep link.
 */

import { useState } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faArrowUpRightFromSquare,
  faBan,
  faCircleExclamation,
  faPenToSquare,
} from '@fortawesome/free-solid-svg-icons'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { scenarioNow } from '@/core/clock'
import type { ChannelContentStaffDto } from '@/features/channels/contract'
import { ContentButton } from '@/features/controller/content/ContentButton'
import { useIssueUpdate } from '../hooks/useIssueUpdate'
import { availableFollowUps, noFollowUpReason, type FollowUpAction } from '../model/followUp'

const ICONS: Readonly<Record<FollowUpAction, IconDefinition>> = {
  update: faPenToSquare,
  upgrade: faArrowUpRightFromSquare,
  cancel: faBan,
}

export interface FollowUpActionsProps {
  readonly item: ChannelContentStaffDto
  readonly readOnly: boolean
  /** Called with the new draft (pre-filled, unpublished). */
  readonly onDraftCreated?: (draft: ChannelContentStaffDto) => void
  /** What to do next with the new draft, in the host's own words. Defaults to the editor's. */
  readonly nextStep?: string
}

const EDITOR_NEXT_STEP = 'Select Back to list, open the draft and publish it.'

export function FollowUpActions({
  item,
  readOnly,
  onDraftCreated,
  nextStep = EDITOR_NEXT_STEP,
}: FollowUpActionsProps) {
  const issue = useIssueUpdate()
  const [created, setCreated] = useState<ChannelContentStaffDto | null>(null)
  if (readOnly) return null
  const now = scenarioNow()
  const options = availableFollowUps(item, now)

  const run = async (action: FollowUpAction) => {
    setCreated(null)
    const draft = await issue.run(item.id, action)
    if (draft === null) return
    setCreated(draft)
    onDraftCreated?.(draft)
  }

  return (
    <Box
      component="section"
      aria-label="Follow-up actions"
      data-testid="weather-follow-ups"
      sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '4px', p: 1.25, display: 'flex', flexDirection: 'column', gap: 1 }}
    >
      <Box sx={{ fontSize: 14, fontWeight: 700 }}>Follow up on this product</Box>
      {options.length === 0 ? (
        <Box data-testid="weather-follow-up-none" sx={{ fontSize: 13, color: 'text.secondary' }}>
          {noFollowUpReason(item, now)}
        </Box>
      ) : (
        <Box role="group" aria-label="Follow-up choices" sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          {options.map(option => (
            <ContentButton
              key={option.action}
              label={option.label}
              ariaLabel={`${option.label}. ${option.effect}`}
              icon={ICONS[option.action]}
              testId={`follow-up-${option.action}`}
              disabled={issue.pending}
              onClick={() => void run(option.action)}
            />
          ))}
        </Box>
      )}
      <Box role="status" aria-live="polite" data-testid="weather-follow-up-status" sx={{ fontSize: 13 }}>
        {issue.pending ? 'Creating the draft' : ''}
        {created !== null
          ? `Draft created: ${created.headline}. Participants see no change yet: nothing has been published. ${nextStep}`
          : ''}
      </Box>
      {issue.error !== null ? (
        <Box role="alert" data-testid="weather-follow-up-error" sx={{ display: 'flex', gap: 0.75, alignItems: 'center', fontSize: 13, fontWeight: 600 }}>
          <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
          {issue.error.message}
        </Box>
      ) : null}
    </Box>
  )
}

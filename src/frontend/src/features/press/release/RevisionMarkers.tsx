/**
 * features/press/release/RevisionMarkers.tsx
 * ---------------------------------------------------------------------------
 * Visible revision markers (press-room story 09; PRS-005, COR-053): "Updated 2:32 PM" (or
 * "Corrected ...") in SCENARIO time with the optional note, from the participant `revisions[]`
 * ONLY. A `silent_rewrite` has no entry, so it shows nothing; prior versions are never shown.
 * The date is added when the revision falls on a later day than the publish. Text and icon,
 * never colour alone.
 *
 * World: participant.
 */

import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPenToSquare } from '@fortawesome/free-solid-svg-icons'
import type { ContentRevisionDto } from '@/features/channels/contract'
import { createScenarioTimeFormatter } from '@/features/channels/primitives/dateline/datelineFormats'
import { useExerciseContext } from '@/core/exerciseContext'
import styles from '../shared/press.module.css'

export interface RevisionMarkersProps {
  readonly publishedScenarioTime: string
  readonly revisions: readonly ContentRevisionDto[]
}

export function RevisionMarkers({ publishedScenarioTime, revisions }: RevisionMarkersProps) {
  const { timeZone } = useExerciseContext()
  if (revisions.length === 0) return null
  const none = () => ''
  const publishedDay =
    createScenarioTimeFormatter(publishedScenarioTime, timeZone, none).dateline()
  return (
    <ul className={styles.revisions} aria-label="Changes to this release">
      {revisions.map(revision => {
        const at = createScenarioTimeFormatter(revision.scenarioTime, timeZone, none)
        const when = at.dateline() === publishedDay
          ? at.time()
          : `${at.shortDate()}, ${at.time()}`
        return (
          <li key={revision.number} data-testid="revision-marker">
            <FontAwesomeIcon icon={faPenToSquare} aria-hidden="true" />{' '}
            <strong>{revision.kind === 'correction' ? 'Corrected' : 'Updated'}</strong>{' '}
            <time dateTime={revision.scenarioTime}>{when}</time>
            {revision.note === null ? null : <span>{` \u2014 ${revision.note}`}</span>}
          </li>
        )
      })}
    </ul>
  )
}

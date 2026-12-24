/**
 * features/press/approval/ReturnedBanner.tsx
 * ---------------------------------------------------------------------------
 * "RETURNED FOR REVISION" in the author's composer (press-room story 10; D4-007), filling
 * story 07's `returnedBanner` slot: the approver's name, the scenario time and the note.
 *
 * It stays until the author RESUBMITS. The server clears `returnNote` on the first saved edit
 * (story 06), so after that the banner reads the wire record, whose last line is still the
 * return until a new request is filed.
 *
 * The note is plain text rendered as text (never HTML). World: participant. No COBRA, no MUI.
 */

import { useId } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faRotateLeft } from '@fortawesome/free-solid-svg-icons'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ReleaseReturnNoteDto } from '../contract'
import type { ComposerSlotContext } from '../composer/sheet/ReleaseComposer'
import { describeTime } from './approvalText'
import { useReleaseAudit } from './useApprovals'
import styles from './approval.module.css'

export function ReturnedBanner({ context }: { readonly context: ComposerSlotContext }) {
  const { release } = context
  const { timeZone } = useExerciseContext()
  const titleId = useId()
  const trail = useReleaseAudit(release?.id ?? null)
  const latest = trail.data?.[trail.data.length - 1]
  const recorded: ReleaseReturnNoteDto | null = release?.state === 'draft' && latest?.kind === 'returned'
    ? {
      text: latest.note ?? '',
      byDisplayName: latest.by?.displayName ?? 'An approver',
      scenarioTime: latest.scenarioTime,
    }
    : null
  const note = release?.returnNote ?? recorded
  if (note === null) return null
  return (
    <section className={styles.returned} aria-labelledby={titleId} data-testid="returned-banner">
      <h2 id={titleId} className={styles.returnedTitle}>
        <FontAwesomeIcon icon={faRotateLeft} aria-hidden="true" />
        Returned for revision
      </h2>
      <p className={styles.returnedBy}>
        {`${note.byDisplayName}, ${describeTime(note.scenarioTime, timeZone)}`}
      </p>
      <p className={styles.returnedNote}>{note.text}</p>
    </section>
  )
}

/**
 * features/press/composer/sheet/ScheduleRefusedNotice.tsx
 * ---------------------------------------------------------------------------
 * "NOT PUBLISHED AS SCHEDULED" above the sheet: the release was scheduled, the scheduled
 * publish was refused, and it is back in the author's drafts. Rendered from the author DTO's
 * `scheduleRefused` (the server sends it only while the release is a draft and nothing has
 * happened since: no new schedule, publish or approval request), so it goes as soon as the
 * author schedules or publishes again.
 *
 * It says WHEN (the scenario time it was due, COR-053) and what to do, never why: the reason
 * is staff-only (XC-002) and never reaches the author. Static content in the returned banner's
 * pattern, NOT a live region (the press page keeps its own regions; #1043). Icon + heading
 * text, never colour alone.
 *
 * World: participant. CSS Module over skin variables, FontAwesome, no COBRA, no MUI.
 */

import { useId } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCalendarXmark } from '@fortawesome/free-solid-svg-icons'
import { useExerciseContext } from '@/core/exerciseContext'
import { SCHEDULE_REFUSED_TITLE, scheduleRefusedText } from './scheduleRefusedText'
import styles from './sheet.module.css'

export function ScheduleRefusedNotice({ dueScenarioTime }: { readonly dueScenarioTime: string }) {
  const { timeZone } = useExerciseContext()
  const titleId = useId()
  return (
    <section className={styles.refused} aria-labelledby={titleId} data-testid="schedule-refused-notice">
      <h2 id={titleId} className={styles.refusedTitle}>
        <FontAwesomeIcon icon={faCalendarXmark} aria-hidden="true" />
        {SCHEDULE_REFUSED_TITLE}
      </h2>
      <p className={styles.refusedText}>{scheduleRefusedText(dueScenarioTime, timeZone)}</p>
    </section>
  )
}

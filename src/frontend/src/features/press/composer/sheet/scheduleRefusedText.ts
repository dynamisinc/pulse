/**
 * features/press/composer/sheet/scheduleRefusedText.ts
 * ---------------------------------------------------------------------------
 * The words of `ScheduleRefusedNotice`: when the scheduled publish was due, in SCENARIO time in
 * the exercise zone (COR-053), and what to do next. Never why: the reason is staff-only.
 *
 * World: participant (text only). No UI.
 */

import { createScenarioTimeFormatter } from '@/features/channels/primitives/dateline/datelineFormats'

export const SCHEDULE_REFUSED_TITLE = 'Not published as scheduled'

const NEXT_STEP = 'It is back in your drafts; check it and publish or schedule it again.'

/** The notice's sentence, or the timeless one when the due time does not read. */
export function scheduleRefusedText(dueScenarioTime: string, timeZone: string): string {
  if (!Number.isFinite(Date.parse(dueScenarioTime))) {
    return `This release was not published as scheduled. ${NEXT_STEP}`
  }
  const t = createScenarioTimeFormatter(dueScenarioTime, timeZone, () => '')
  const when = `${t.absolute()} ${t.zoneName()}`.trim()
  return `This release was not published at ${when}. ${NEXT_STEP}`
}

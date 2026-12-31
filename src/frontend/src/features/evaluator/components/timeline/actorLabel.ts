/**
 * features/evaluator/components/timeline/actorLabel.ts
 * ---------------------------------------------------------------------------
 * The name a timeline row shows. The server sends `actorName: null` when the persona or outlet
 * does not resolve in the exercise (story 05): the row says so, never a blank.
 */

import type { TimelineRow } from '../../services/timelineService'

export function actorLabel(row: Pick<TimelineRow, 'actorName' | 'kind'>): string {
  if (row.actorName !== null && row.actorName.trim() !== '') return row.actorName
  switch (row.kind) {
    case 'post':
    case 'reply':
    case 'takedown':
      return 'Unknown account'
    case 'content_published':
    case 'content_revised':
    case 'content_retracted':
      return 'Unknown outlet'
    case 'note':
      return 'Unknown evaluator'
    default:
      return 'Unknown source'
  }
}

/**
 * features/evaluator/components/timeline/timelineFilterState.ts
 * ---------------------------------------------------------------------------
 * What the timeline's filter bar holds, and where it starts (story 06).
 */

import type { TimelineRowChannel, TimelineRowOrigin } from '../../services/timelineService'

/** Every channel the server has rows for, in chip order. */
export const TIMELINE_CHANNELS: readonly TimelineRowChannel[] = [
  'social', 'news', 'press', 'weather', 'system',
]

export interface TimelineFilterState {
  channel: readonly TimelineRowChannel[]
  origin: readonly TimelineRowOrigin[]
  /** `datetime-local` values read in the exercise time zone. */
  from: string
  to: string
  search: string
  includeNoise: boolean
}

export const INITIAL_TIMELINE_FILTERS: TimelineFilterState = {
  channel: [],
  origin: [],
  from: '',
  to: '',
  search: '',
  includeNoise: false,
}

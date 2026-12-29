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

/** The channel word on a row. */
export const CHANNEL_CHIP_WORD: Record<TimelineRowChannel, string> = {
  social: 'SOCIAL',
  news: 'NEWS',
  press: 'PRESS',
  weather: 'WEATHER',
  system: 'SYSTEM',
}

/** The channel filter's words: `system` is mostly inject firings, so the filter says so. */
export const CHANNEL_FILTER_WORD: Record<TimelineRowChannel, string> = {
  ...CHANNEL_CHIP_WORD,
  system: 'SYSTEM / INJECTS',
}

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

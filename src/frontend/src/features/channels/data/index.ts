/**
 * features/channels/data — FC-8 `data/` barrel (channels-foundation stories 09
 * and 15): the one channel-stream subscription, the content read hooks and the
 * reader telemetry hook. (`resetContentViewTelemetry` is deliberately NOT exported here.)
 */

export {
  useChannelStream,
  type UseChannelStreamOptions,
  type UseChannelStreamResult,
} from './useChannelStream'
export { useOutlets, type UseOutletsResult } from './useOutlets'
export {
  useContentList,
  type UseContentListOptions,
  type UseContentListParams,
  type UseContentListResult,
} from './useContentList'
export {
  useContentItem,
  type ContentItemStatus,
  type UseContentItemOptions,
  type UseContentItemResult,
} from './useContentItem'
export {
  CONTENT_DWELL_MAX_SECONDS,
  useContentViewTelemetry,
  type ContentViewExtraPayload,
  type ContentViewTelemetryOptions,
} from './useContentViewTelemetry'
export type {
  ChannelReadStatus,
  ContentListFilters,
  ContentReadResult,
  OutletsReadResult,
} from './contentApi'
export type { ContentListData, ContentListPage } from './streamMerge'
/**
 * For a page that owns a RESOLVED READ rather than a content list (the weather site): the
 * fail-closed confirmation ledger and the burst-safe refetch window the list/item hooks use.
 */
export { stampRead, useReadConfirmation } from './readConfirmation'
export { RECHECK_RETRY_DELAYS_MS, useRecheckRecovery } from './useRecheckRecovery'
export { createRefetchScheduler, STREAM_REFETCH_WINDOW_MS, type RefetchScheduler } from './cacheWrite'
export { useExerciseBoundFrames } from './useExerciseBoundFrames'

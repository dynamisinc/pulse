/**
 * features/channels/data — FC-8 `data/` barrel (channels-foundation stories 09
 * and 15): the one channel-stream subscription, the content read hooks and the
 * reader telemetry hook.
 */

export {
  useChannelStream,
  type UseChannelStreamOptions,
  type UseChannelStreamResult,
} from './useChannelStream'
export { useOutlets } from './useOutlets'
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
  resetContentViewTelemetry,
  useContentViewTelemetry,
  type ContentViewExtraPayload,
  type ContentViewTelemetryOptions,
} from './useContentViewTelemetry'
export type { ContentListFilters, ContentReadResult } from './contentApi'

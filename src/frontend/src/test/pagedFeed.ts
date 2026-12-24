/**
 * test/pagedFeed.ts
 * ---------------------------------------------------------------------------
 * Paging fields for a stubbed `useFeed()` / `useTagFeed()`: one short page, nothing older. Spread
 * it first and override what the test is about.
 */
export const ONE_PAGE = {
  loading: false,
  error: undefined as unknown,
  hasMore: false,
  loadingMore: false,
  loadMoreFailed: false,
  loadMore: () => {},
  refresh: () => Promise.resolve(undefined),
}

/** A resolved, empty `useFeed()` result. */
export const EMPTY_FEED = { ...ONE_PAGE, posts: [], older: [] }

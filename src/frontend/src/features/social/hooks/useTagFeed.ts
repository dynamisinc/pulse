/**
 * features/social/hooks/useTagFeed.ts
 * ---------------------------------------------------------------------------
 * The posts carrying one hashtag, a page at a time (feeds-discovery/08, #345; SOC-040).
 * Participant world: a data hook. The SERVER matches the tag over the whole exercise
 * (`GET /api/feed?tag=`), so a post older than the feed's newest page is still found. The
 * exercise comes from the session (COR-001).
 */

import { useCallback } from 'react'
import { usePersonas } from '@/features/personas'
import { resolveFeed } from '../services/feedService'
import type { PostPageRequest } from '../services/postPaging'
import { useVisiblePages, type PostPages } from './useAssembledPages'
import { usePostPages, type UsePostPagesResult } from './usePostPages'

export const TAG_PAGE_SIZE = 100

export interface UseTagFeedResult extends Omit<UsePostPagesResult, 'pages' | 'newestPages'> {
  /** The loaded pages, newest first, without posts taken down this session. */
  readonly pages: PostPages
}

/** @param tag The normalized tag: no `#`, lowercase. */
export function useTagFeed(tag: string): UseTagFeedResult {
  const { personas, loading, error } = usePersonas()
  const fetchPage = useCallback(
    (page: PostPageRequest) => resolveFeed('all', { tag, page }),
    [tag],
  )
  const feed = usePostPages(fetchPage, TAG_PAGE_SIZE)
  return {
    ...feed,
    pages: useVisiblePages(feed.pages, personas),
    loading: feed.loading || loading,
    error: feed.error ?? error,
  }
}

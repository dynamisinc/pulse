/**
 * features/press/data/draftCache.ts
 * ---------------------------------------------------------------------------
 * Keeps the wire's "Your drafts" cache (press fault F3, `pressDraftsKey`) honest after a write
 * in this tab, so a release that left `draft` is never offered again from the cache:
 *
 *  - `dropDraft`: the release is no longer a draft (submitted for approval, published,
 *    scheduled) or is gone (deleted). Its row leaves the cached list at once, and the list is
 *    read again.
 *  - `refreshDrafts`: the draft list may have changed in some other way (a save that created a
 *    draft or turned a returned release back into one, an embargo cancelled, an approver's
 *    decision). The list is read again.
 *
 * Only the cache is touched: a list that is not on screen is simply marked stale (it reads
 * again on its next mount anyway).
 *
 * World: participant (data only). No UI.
 */

import type { QueryClient } from '@tanstack/react-query'
import type { ReleaseAuthorDto } from '../contract'
import { pressDraftsKey } from './pressKeys'

export function refreshDrafts(queryClient: QueryClient, exerciseId: string): void {
  void queryClient.invalidateQueries({ queryKey: pressDraftsKey(exerciseId) })
}

export function dropDraft(queryClient: QueryClient, exerciseId: string, releaseId: string): void {
  queryClient.setQueryData<readonly ReleaseAuthorDto[]>(
    pressDraftsKey(exerciseId),
    list => list?.filter(release => release.id !== releaseId),
  )
  refreshDrafts(queryClient, exerciseId)
}

/** After `next` was adopted from the server: drop it if it left draft, else read again. */
export function settleDraft(
  queryClient: QueryClient,
  exerciseId: string,
  next: ReleaseAuthorDto,
): void {
  if (next.state === 'draft') refreshDrafts(queryClient, exerciseId)
  else dropDraft(queryClient, exerciseId, next.id)
}

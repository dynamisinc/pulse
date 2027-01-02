/**
 * features/press/data/useRelease.ts
 * ---------------------------------------------------------------------------
 * The release hooks the composer (and later press stories) build on:
 *
 *  - `useRelease(id)`     one release, author view (`GET /press/releases/{id}`).
 *                         Read ONCE per mount (never refetched on focus): the
 *                         composer owns the text while it is open, and a changed
 *                         server copy reaches it through the 409 path instead.
 *  - `useSaveRelease()`   create-or-update, the autosave write. `id === null`
 *                         creates (version 0); otherwise it PUTs the version. On
 *                         success the answer seeds the release's cache entry.
 *  - `useDeleteRelease()` soft-delete an own draft.
 *
 * Keyed by exercise (XC-001); the id never reaches a URL.
 *
 * World: participant (data only). No UI.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ReleaseAuthorDto } from '../contract'
import { dropDraft, settleDraft } from './draftCache'
import { createRelease, deleteRelease, fetchRelease, updateRelease } from './pressApi'
import { PressApiError } from './pressErrors'
import { pressReleaseKey } from './pressKeys'
import type { ReleaseWriteBody } from './pressWriteBody'

export function useRelease(releaseId: string | null) {
  const { exerciseId } = useExerciseContext()
  return useQuery({
    queryKey: pressReleaseKey(exerciseId, releaseId ?? ''),
    queryFn: ({ signal }) => fetchRelease(releaseId ?? '', signal),
    enabled: releaseId !== null,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: (count, error) => count < 2 && !(error instanceof PressApiError && error.status === 404),
  })
}

export interface SaveReleaseVariables {
  /** `null` creates the draft. */
  readonly id: string | null
  readonly body: ReleaseWriteBody
}

export function useSaveRelease() {
  const queryClient = useQueryClient()
  const { exerciseId } = useExerciseContext()
  return useMutation<ReleaseAuthorDto, Error, SaveReleaseVariables>({
    mutationFn: ({ id, body }) => (id === null ? createRelease(body) : updateRelease(id, body)),
    onSuccess: saved => {
      queryClient.setQueryData(pressReleaseKey(exerciseId, saved.id), saved)
      // F3: a new draft, or a returned release saved back into a draft, belongs in "Your drafts".
      settleDraft(queryClient, exerciseId, saved)
    },
  })
}

export function useDeleteRelease() {
  const queryClient = useQueryClient()
  const { exerciseId } = useExerciseContext()
  return useMutation<void, Error, string>({
    mutationFn: id => deleteRelease(id),
    onSuccess: (_void, id) => {
      queryClient.removeQueries({ queryKey: pressReleaseKey(exerciseId, id) })
      dropDraft(queryClient, exerciseId, id)
    },
  })
}

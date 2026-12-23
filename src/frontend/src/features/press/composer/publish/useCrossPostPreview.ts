/**
 * features/press/composer/publish/useCrossPostPreview.ts
 * ---------------------------------------------------------------------------
 * The live link card of the cross-post (press-room story 08; D4-004): `crosspost-preview`,
 * re-read (debounced) as the saved release changes. The panel owns it, so the checkbox, the
 * card and the confirm sheet all name the handle the SERVER would post as.
 *
 * Its query key has its own root, outside `pressRootKey`, so invalidating the press data
 * never re-fires a rate-limited preview; it is still keyed by exercise (XC-001).
 *
 * World: participant (data only).
 */

import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { isPageIdentityCurrent } from '@/core/auth/tokenStore'
import { useExerciseContext } from '@/core/exerciseContext'
import { fetchCrossPostPreview, type ReleaseCrossPostPreviewDto } from './publishApi'

export const PREVIEW_DEBOUNCE_MS = 800

export const crossPostPreviewKey = (
  exerciseId: string,
  releaseId: string | null,
  version: number,
) => ['press-crosspost-preview', exerciseId, releaseId, version] as const

export interface CrossPostPreviewState {
  readonly card: ReleaseCrossPostPreviewDto | undefined
  readonly failed: boolean
}

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs)
    return () => clearTimeout(timer)
  }, [value, delayMs])
  return debounced
}

export function useCrossPostPreview(
  wanted: boolean,
  release: { readonly id: string, readonly version: number } | null,
  debounceMs: number = PREVIEW_DEBOUNCE_MS,
): CrossPostPreviewState {
  const { exerciseId } = useExerciseContext()
  const releaseId = release?.id ?? null
  const version = useDebounced(release?.version ?? 0, debounceMs)
  const query = useQuery({
    queryKey: crossPostPreviewKey(exerciseId, releaseId, version),
    queryFn: ({ signal }) => fetchCrossPostPreview(releaseId ?? '', signal),
    enabled: wanted && releaseId !== null && isPageIdentityCurrent(),
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    // The card stays up while a newer version of the SAME release loads.
    placeholderData: previous => previous,
  })
  return { card: query.data, failed: query.isError }
}

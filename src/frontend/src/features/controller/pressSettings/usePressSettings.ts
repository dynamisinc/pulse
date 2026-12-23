/**
 * features/controller/pressSettings/usePressSettings.ts
 * ---------------------------------------------------------------------------
 * React Query hooks for the approval-gate settings. The key carries the exercise id for caching
 * only; nothing sends it (COR-001). A save seeds the cache with the server's response.
 */

import { replaceEqualDeep, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import { getPressSettings, savePressSettings, type PressSettingsError } from './pressSettingsService'
import type { PressApprovalSettings, PressApprovalSettingsWrite } from './pressSettingsTypes'

export const pressSettingsKey = (exerciseId: string) =>
  ['staff', 'press-approval-settings', exerciseId] as const

/** A read older than what is cached (a late answer) never replaces it. */
export function keepNewer(
  current: PressApprovalSettings | undefined,
  next: PressApprovalSettings,
): PressApprovalSettings {
  if (current && next.version < current.version) return current
  return replaceEqualDeep(current, next)
}

const settingsQuery = (exerciseId: string) => ({
  queryKey: pressSettingsKey(exerciseId),
  queryFn: getPressSettings,
  structuralSharing: (current: unknown, next: unknown) => keepNewer(
    current as PressApprovalSettings | undefined,
    next as PressApprovalSettings,
  ),
})

export function usePressSettings() {
  const { exerciseId } = useExerciseContext()
  return useQuery<PressApprovalSettings, PressSettingsError>(settingsQuery(exerciseId))
}

export function useSavePressSettings() {
  const { exerciseId } = useExerciseContext()
  const queryClient = useQueryClient()
  const adopt = (settings: PressApprovalSettings) =>
    queryClient.setQueryData<PressApprovalSettings>(
      pressSettingsKey(exerciseId),
      current => keepNewer(current, settings),
    )
  const mutation = useMutation<
    PressApprovalSettings, PressSettingsError, PressApprovalSettingsWrite
  >({
    mutationFn: savePressSettings,
    // A read still in flight must not land afterwards and put the pre-save settings back.
    onMutate: () => queryClient.cancelQueries({ queryKey: pressSettingsKey(exerciseId) }),
    onSuccess: adopt,
  })
  /** Reads the settings again. THROWS on failure: a stale cache is never passed off as fresh. */
  const reloadFromServer = () => queryClient.fetchQuery({
    ...settingsQuery(exerciseId),
    staleTime: 0,
    retry: false,
  })
  return { ...mutation, adopt, reloadFromServer }
}

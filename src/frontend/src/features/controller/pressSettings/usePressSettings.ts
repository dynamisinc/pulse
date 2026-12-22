/**
 * features/controller/pressSettings/usePressSettings.ts
 * ---------------------------------------------------------------------------
 * React Query hooks for the approval-gate settings. The key carries the exercise id for caching
 * only; nothing sends it (COR-001). A save seeds the cache with the server's response.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import { getPressSettings, savePressSettings, type PressSettingsError } from './pressSettingsService'
import type { PressApprovalSettings, PressApprovalSettingsWrite } from './pressSettingsTypes'

export const pressSettingsKey = (exerciseId: string) =>
  ['staff', 'press-approval-settings', exerciseId] as const

export function usePressSettings() {
  const { exerciseId } = useExerciseContext()
  return useQuery<PressApprovalSettings, PressSettingsError>({
    queryKey: pressSettingsKey(exerciseId),
    queryFn: getPressSettings,
  })
}

export function useSavePressSettings() {
  const { exerciseId } = useExerciseContext()
  const queryClient = useQueryClient()
  const adopt = (settings: PressApprovalSettings) =>
    queryClient.setQueryData(pressSettingsKey(exerciseId), settings)
  const mutation = useMutation<
    PressApprovalSettings, PressSettingsError, PressApprovalSettingsWrite
  >({ mutationFn: savePressSettings, onSuccess: adopt })
  const reloadFromServer = async () => {
    await queryClient.refetchQueries({ queryKey: pressSettingsKey(exerciseId) })
    return queryClient.getQueryData<PressApprovalSettings>(pressSettingsKey(exerciseId))
  }
  return { ...mutation, adopt, reloadFromServer }
}

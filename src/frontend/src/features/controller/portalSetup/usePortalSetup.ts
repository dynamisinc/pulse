/**
 * features/controller/portalSetup/usePortalSetup.ts
 * ---------------------------------------------------------------------------
 * React Query hooks for the portal setup console. STAFF world, no UI.
 *
 * Keys start with `portal-setup` and carry the active `exerciseId` (a CACHE KEY ONLY, never sent,
 * COR-001), so an exercise switch cannot show another exercise's rows, and nothing here shares a
 * cache entry with the participant portal's `GET /api/portal`.
 */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type { PortalConfigStaffDto } from '@/features/portal/contract'
import { getEnabledChannelIds, getPortalConfig, listResources } from './portalSetupService'
import type { StaffResource } from './types'

export const portalSetupKeys = {
  config: (exerciseId: string) => ['portal-setup', exerciseId, 'config'] as const,
  resources: (exerciseId: string) => ['portal-setup', exerciseId, 'resources'] as const,
  channels: (exerciseId: string) => ['portal-setup', exerciseId, 'channels'] as const,
}

export function usePortalConfig() {
  const { exerciseId } = useExerciseContext()
  const client = useQueryClient()
  const queryKey = portalSetupKeys.config(exerciseId)
  const query = useQuery({ queryKey, queryFn: getPortalConfig, staleTime: 0 })
  return {
    query,
    /** Adopts a server answer (the PUT response); an older read in flight cannot undo it. */
    setConfig: async (config: PortalConfigStaffDto): Promise<void> => {
      await client.cancelQueries({ queryKey })
      client.setQueryData(queryKey, config)
    },
    /**
     * A fresh read for reload-and-reapply; rejects on failure. It reads directly, because a
     * cancelled query read resolves with the old cached data. Older reads are then cancelled.
     */
    reload: async (): Promise<PortalConfigStaffDto> => {
      const latest = await getPortalConfig()
      await client.cancelQueries({ queryKey })
      client.setQueryData(queryKey, latest)
      return latest
    },
  }
}

export function usePortalResources() {
  const { exerciseId } = useExerciseContext()
  const client = useQueryClient()
  const queryKey = portalSetupKeys.resources(exerciseId)
  const query = useQuery({ queryKey, queryFn: listResources, staleTime: 0 })
  return {
    query,
    /** Writes a command's result into the list; an older read in flight cannot undo it. */
    updateList: async (
      change: (rows: readonly StaffResource[]) => readonly StaffResource[],
    ): Promise<void> => {
      await client.cancelQueries({ queryKey })
      client.setQueryData<readonly StaffResource[]>(queryKey, rows => change(rows ?? []))
    },
    /** As the config's `reload`: a read that nothing can cancel. */
    reload: async (): Promise<readonly StaffResource[]> => {
      const latest = await listResources()
      await client.cancelQueries({ queryKey })
      client.setQueryData<readonly StaffResource[]>(queryKey, latest)
      return latest
    },
  }
}

export function useEnabledChannelIds() {
  const { exerciseId } = useExerciseContext()
  return useQuery({
    queryKey: portalSetupKeys.channels(exerciseId),
    queryFn: getEnabledChannelIds,
    staleTime: 0,
  })
}

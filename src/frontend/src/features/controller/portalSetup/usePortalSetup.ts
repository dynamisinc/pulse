/**
 * features/controller/portalSetup/usePortalSetup.ts
 * ---------------------------------------------------------------------------
 * React Query hooks for the portal setup console. STAFF world, no UI.
 *
 * Keys start with `portal-setup` and carry the active `exerciseId` (a CACHE KEY ONLY, never sent,
 * COR-001), so an exercise switch cannot show another exercise's rows, and nothing here shares a
 * cache entry with the participant portal's `GET /api/portal`.
 *
 * Writes and reloads of one key share a generation number, so a read that answers late cannot put
 * older data back over a command's result or over a later read.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type { PortalConfigStaffDto } from '@/features/portal/contract'
import { contentKeys } from '../content/useContentData'
import {
  getEnabledChannelIds,
  getPortalConfig,
  listResources,
  seedStarterStories,
} from './portalSetupService'
import type { StaffResource } from './types'

export const portalSetupKeys = {
  config: (exerciseId: string) => ['portal-setup', exerciseId, 'config'] as const,
  resources: (exerciseId: string) => ['portal-setup', exerciseId, 'resources'] as const,
  channels: (exerciseId: string) => ['portal-setup', exerciseId, 'channels'] as const,
}

const generations = new WeakMap<QueryClient, Map<string, number>>()

/** Cache writing for one key, shared by every hook instance on the same client. */
function cacheOf<T>(client: QueryClient, queryKey: QueryKey) {
  const counts = generations.get(client) ?? new Map<string, number>()
  generations.set(client, counts)
  const id = JSON.stringify(queryKey)
  const bump = (): number => {
    const next = (counts.get(id) ?? 0) + 1
    counts.set(id, next)
    return next
  }
  return {
    /** Writes a command's answer; an older read in flight cannot undo it. */
    write: async (change: (current: T | undefined) => T): Promise<void> => {
      bump()
      await client.cancelQueries({ queryKey })
      client.setQueryData<T>(queryKey, change)
    },
    /**
     * A fresh read that nothing can cancel (a cancelled query read resolves with the old cached
     * data). It is always returned, but cached only if no write or later reload has begun since.
     */
    reload: async (read: () => Promise<T>): Promise<T> => {
      const mine = bump()
      const latest = await read()
      if (counts.get(id) !== mine) return latest
      await client.cancelQueries({ queryKey })
      if (counts.get(id) === mine) client.setQueryData<T>(queryKey, latest)
      return latest
    },
  }
}

export function usePortalConfig() {
  const { exerciseId } = useExerciseContext()
  const client = useQueryClient()
  const queryKey = portalSetupKeys.config(exerciseId)
  const query = useQuery({ queryKey, queryFn: getPortalConfig, staleTime: 0 })
  const cache = cacheOf<PortalConfigStaffDto>(client, queryKey)
  return {
    query,
    /** Adopts a server answer (the PUT response); an older read in flight cannot undo it. */
    setConfig: (config: PortalConfigStaffDto): Promise<void> => cache.write(() => config),
    /** A fresh read for reload-and-reapply; rejects on failure. */
    reload: (): Promise<PortalConfigStaffDto> => cache.reload(getPortalConfig),
  }
}

export function usePortalResources() {
  const { exerciseId } = useExerciseContext()
  const client = useQueryClient()
  const queryKey = portalSetupKeys.resources(exerciseId)
  const query = useQuery({ queryKey, queryFn: listResources, staleTime: 0 })
  const cache = cacheOf<readonly StaffResource[]>(client, queryKey)
  return {
    query,
    /** Writes a command's result into the list; an older read in flight cannot undo it. */
    updateList: (
      change: (rows: readonly StaffResource[]) => readonly StaffResource[],
    ): Promise<void> => cache.write(rows => change(rows ?? [])),
    /** As the config's `reload`. */
    reload: (): Promise<readonly StaffResource[]> => cache.reload(listResources),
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

/**
 * The starter-story seed (story 21). Afterwards, success or not (a failed call may still have
 * created some), the content lists and the Top Stories board are re-read. `networkMode: 'always'`
 * makes an offline press fail with the retry message rather than wait, paused, for a connection.
 */
export function useSeedStarterStories() {
  const { exerciseId } = useExerciseContext()
  const client = useQueryClient()
  return useMutation({
    mutationFn: seedStarterStories,
    networkMode: 'always',
    onSettled: () => {
      void client.invalidateQueries({ queryKey: contentKeys.all(exerciseId) })
    },
  })
}

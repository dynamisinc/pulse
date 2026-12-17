/**
 * features/weather/staff/zones/useZoneAdmin.ts
 * ---------------------------------------------------------------------------
 * The zone admin's data hooks (weather-source story 13). STAFF world, no UI.
 *
 *   useZoneAdminList()  the full staff list (id, order, version, description) for the panel.
 *   useZoneAdmin()      create / edit / make default / move / remove.
 *
 * CACHE. Both sit under the weather READ root (`weatherReadKey`), the same root the editors'
 * `useStaffZones` and the participant `useZones` read from. After EVERY write (and after a
 * failed one, so a stale panel heals) the whole root is invalidated, so the editors' zone
 * picker, the participant site's zone list and the site reads all refetch without a reload.
 *
 * REORDER is a PUT per zone whose `sortOrder` has to change (a swap rewrites two; the API has
 * no reorder route). They
 * run one after another and stop at the first failure; the list is refetched either way.
 * Nothing here sends an exercise id to the server: the session scopes the calls (XC-001). The
 * id only
 * keys the cache and, in mock mode, picks the mock store (a header the mock adapter swallows).
 */

import { useCallback, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import { weatherReadKey } from '../../hooks/weatherQueryKeys'
import {
  createZone,
  deleteZone,
  fetchZoneAdminList,
  fetchZoneUsage,
  updateZone,
} from './zoneAdminService'
import {
  type WeatherZoneStaff,
  type WeatherZoneStaffList,
  type ZoneUser,
  type WeatherZoneWrite,
} from './zoneAdminTypes'

export function useZoneAdminList() {
  const { exerciseId } = useExerciseContext()
  return useQuery<WeatherZoneStaffList>({
    queryKey: [...weatherReadKey(exerciseId), 'staff-zones-admin'],
    queryFn: ({ signal }) => fetchZoneAdminList(signal, exerciseId),
  })
}

export type ZoneInForce =
  | { readonly status: 'loading' }
  /** The read failed, or it was cut off with nothing found: refuse the delete (fail closed). */
  | { readonly status: 'unknown'; readonly reason: 'failed' | 'truncated' }
  /** `count` is the server's total; `users` the (possibly shorter) list it sent. */
  | { readonly status: 'ready'; readonly count: number; readonly users: readonly ZoneUser[] }

/**
 * The delete guard's client half (CR-001): the products that still use the zone, from the server's
 * own usage route (`GET /weather/zones/{id}/usage`, the delete guard's exact rule, so the
 * dialog and the 409 cannot disagree), read FRESH each time the delete dialog opens (never
 * a cached answer).
 * Anything but a clean answer is `unknown`, which the dialog treats as "refuse"; a truncated answer
 * that found nothing is unknown too (it may have missed one).
 */
export function useZoneInForce(zoneId: string): ZoneInForce {
  const { exerciseId } = useExerciseContext()
  const { data, isError, isPending } = useQuery({
    queryKey: [...weatherReadKey(exerciseId), 'zone-in-force', zoneId],
    queryFn: ({ signal }) => fetchZoneUsage(zoneId, signal, exerciseId),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
  if (isPending) return { status: 'loading' }
  if (isError || data === undefined) return { status: 'unknown', reason: 'failed' }
  if (data.count === 0 && data.truncated) return { status: 'unknown', reason: 'truncated' }
  return { status: 'ready', count: data.count, users: data.items }
}

/** An edit body that changes nothing but what `change` says. */
function bodyOf(zone: WeatherZoneStaff, change: Partial<WeatherZoneWrite> = {}): WeatherZoneWrite {
  return {
    slug: zone.slug,
    name: zone.name,
    kind: zone.kind,
    description: zone.description,
    sortOrder: zone.sortOrder,
    version: zone.version,
    ...change,
  }
}

export interface ZoneAdminActions {
  readonly busy: boolean
  create: (values: Omit<WeatherZoneWrite, 'sortOrder' | 'isDefault' | 'version'>) => Promise<void>
  edit: (zone: WeatherZoneStaff, values: Pick<WeatherZoneWrite, 'name' | 'kind' | 'description'>) => Promise<void>
  makeDefault: (zone: WeatherZoneStaff) => Promise<void>
  /** Writes the new display order of the WHOLE list (only zones whose order changed are sent). */
  reorder: (inOrder: readonly WeatherZoneStaff[]) => Promise<void>
  remove: (zone: WeatherZoneStaff) => Promise<void>
}

export function useZoneAdmin(): ZoneAdminActions {
  const { exerciseId } = useExerciseContext()
  const client = useQueryClient()
  const [pending, setPending] = useState(0)

  const run = useCallback(async (
    work: () => Promise<unknown>,
    isDelete = false,
  ): Promise<void> => {
    setPending(count => count + 1)
    let succeeded = false
    try {
      await work()
      succeeded = true
    } finally {
      // Stay busy until the refetch lands: a second action sent before it would carry a
      // stale version.
      try {
        // After a SUCCESSFUL delete the dialog's own usage check is skipped (the zone is gone, so
        // refetching it is waste). After a failed one (a 409 refusal) it is refreshed, so the
        // dialog never shows the refusal next to a stale "allowed" check.
        await client.invalidateQueries({
          queryKey: weatherReadKey(exerciseId),
          predicate: query => !(isDelete && succeeded && query.queryKey.includes('zone-in-force')),
        })
      } finally {
        setPending(count => count - 1)
      }
    }
  }, [client, exerciseId])

  return {
    busy: pending > 0,
    create: values => run(() => createZone({ ...values }, exerciseId)),
    edit: (zone, values) => run(() => updateZone(zone.id, bodyOf(zone, values), exerciseId)),
    makeDefault: zone => run(() =>
      updateZone(zone.id, bodyOf(zone, { isDefault: true }), exerciseId)),
    reorder: inOrder => run(async () => {
      // Hand out the orders already in use, so a swap rewrites two zones, not all of them. Ties or
      // a single zone fall back to 1..n so the result is a strict order.
      const used = inOrder.map(zone => zone.sortOrder).sort((a, b) => a - b)
      const strict = used.every((value, index) => index === 0 || value > (used[index - 1] ?? -1))
      for (const [index, zone] of inOrder.entries()) {
        const sortOrder = strict ? (used[index] ?? index + 1) : index + 1
        if (zone.sortOrder === sortOrder) continue
        await updateZone(zone.id, bodyOf(zone, { sortOrder }), exerciseId)
      }
    }),
    remove: zone => run(() => deleteZone(zone.id, zone.version, exerciseId), true),
  }
}

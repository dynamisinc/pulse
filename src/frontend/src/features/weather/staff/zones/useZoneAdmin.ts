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
 * REORDER is a PUT per zone whose `sortOrder` has to change (a swap rewrites two) (the API has no reorder route). They
 * run one after another and stop at the first failure; the list is refetched either way.
 * Nothing here sends an exercise id: the session scopes the calls (XC-001).
 */

import { useCallback, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import { weatherReadKey } from '../../hooks/weatherQueryKeys'
import { createZone, deleteZone, fetchZoneAdminList, updateZone } from './zoneAdminService'
import type { WeatherZoneStaff, WeatherZoneStaffList, WeatherZoneWrite } from './zoneAdminTypes'

export function useZoneAdminList() {
  const { exerciseId } = useExerciseContext()
  return useQuery<WeatherZoneStaffList>({
    queryKey: [...weatherReadKey(exerciseId), 'staff-zones-admin'],
    queryFn: ({ signal }) => fetchZoneAdminList(signal),
  })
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

  const run = useCallback(async (work: () => Promise<unknown>): Promise<void> => {
    setPending(count => count + 1)
    try {
      await work()
    } finally {
      setPending(count => count - 1)
      await client.invalidateQueries({ queryKey: weatherReadKey(exerciseId) })
    }
  }, [client, exerciseId])

  return {
    busy: pending > 0,
    create: values => run(() => createZone({ ...values })),
    edit: (zone, values) => run(() => updateZone(zone.id, bodyOf(zone, values))),
    makeDefault: zone => run(() => updateZone(zone.id, bodyOf(zone, { isDefault: true }))),
    reorder: inOrder => run(async () => {
      // Hand out the orders already in use, so a swap rewrites two zones, not all of them. Ties or
      // a single zone fall back to 1..n so the result is a strict order.
      const used = inOrder.map(zone => zone.sortOrder).sort((a, b) => a - b)
      const strict = used.every((value, index) => index === 0 || value > (used[index - 1] ?? -1))
      for (const [index, zone] of inOrder.entries()) {
        const sortOrder = strict ? (used[index] ?? index + 1) : index + 1
        if (zone.sortOrder === sortOrder) continue
        await updateZone(zone.id, bodyOf(zone, { sortOrder }))
      }
    }),
    remove: zone => run(() => deleteZone(zone.id, zone.version)),
  }
}

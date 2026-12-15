/**
 * features/weather/hooks/weatherQueryKeys.ts
 * ---------------------------------------------------------------------------
 * React Query keys for the weather read hooks (story 03, #754), scoped like the
 * channels keys: the session's `exerciseId` KEYS the cache only (XC-001) and is
 * never sent. They live under their OWN sub-root `['channels', ex, 'weather', 'read']`,
 * because `['channels', ex, 'weather']` is a prefix of the foundation's weather
 * outlets and content keys: invalidating it would refetch (and cancel) those too.
 *
 *   ['channels', ex, 'weather', 'read', 'site', zone | null]
 *   ['channels', ex, 'weather', 'read', 'summary', zone | null]
 *   ['channels', ex, 'weather', 'read', 'zones']
 *
 * `null` is the default zone (no `zone` param). `weatherReadKey` is the prefix
 * for invalidating every weather read at once and matches no foundation key.
 */

import { useMemo } from 'react'
import { useExerciseContext } from '@/core/exerciseContext'

export const weatherReadKey = (exerciseId: string) => ['channels', exerciseId, 'weather', 'read'] as const

export const weatherSiteKey = (exerciseId: string, zone: string | null) =>
  [...weatherReadKey(exerciseId), 'site', zone] as const

export const weatherSummaryKey = (exerciseId: string, zone: string | null) =>
  [...weatherReadKey(exerciseId), 'summary', zone] as const

export const weatherZonesKey = (exerciseId: string) =>
  [...weatherReadKey(exerciseId), 'zones'] as const

/**
 * The site / summary key, MEMOIZED: the key builders return a new array every call, and a consumer
 * that layers `useReadConfirmation` (which watches the key) should hand it one stable identity.
 * `''` means the default zone, as in `useWeatherSite`.
 */
export function useWeatherSiteKey(zone?: string) {
  const { exerciseId } = useExerciseContext()
  return useMemo(() => weatherSiteKey(exerciseId, zone || null), [exerciseId, zone])
}

export function useWeatherSummaryKey(zone?: string) {
  const { exerciseId } = useExerciseContext()
  return useMemo(() => weatherSummaryKey(exerciseId, zone || null), [exerciseId, zone])
}

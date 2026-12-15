/**
 * features/weather/hooks/weatherQueryKeys.ts
 * ---------------------------------------------------------------------------
 * React Query keys for the weather read hooks (story 03, #754), scoped like the
 * channels keys: the session's `exerciseId` KEYS the cache only (XC-001) and is
 * never sent. They sit under `['channels', exerciseId, 'weather']`, beside (not
 * inside) the foundation's `'content'` subtree.
 *
 *   ['channels', ex, 'weather', 'site', zone | null]
 *   ['channels', ex, 'weather', 'summary', zone | null]
 *   ['channels', ex, 'weather', 'zones']
 *
 * `null` is the default zone (no `zone` param). `weatherReadKey` is the prefix
 * for invalidating every weather read at once (story 08's stream refetch).
 */

export const weatherReadKey = (exerciseId: string) => ['channels', exerciseId, 'weather'] as const

export const weatherSiteKey = (exerciseId: string, zone: string | null) =>
  [...weatherReadKey(exerciseId), 'site', zone] as const

export const weatherSummaryKey = (exerciseId: string, zone: string | null) =>
  [...weatherReadKey(exerciseId), 'summary', zone] as const

export const weatherZonesKey = (exerciseId: string) =>
  [...weatherReadKey(exerciseId), 'zones'] as const

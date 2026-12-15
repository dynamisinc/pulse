/**
 * features/weather/routes/paths.ts
 * ---------------------------------------------------------------------------
 * Host-relative weather paths (FC-4), so no component hand-builds a URL string. Slugs are
 * URL-encoded. Pure; world: participant.
 */

export const WEATHER_PATH_PREFIX = '/weather'
export const WEATHER_SITE_PATH = '/weather'

/** `/weather/zones/:zoneSlug` */
export function weatherZonePath(zoneSlug: string): string {
  return `${WEATHER_PATH_PREFIX}/zones/${encodeURIComponent(zoneSlug)}`
}

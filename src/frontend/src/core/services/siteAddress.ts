/**
 * core/services/siteAddress.ts
 * ---------------------------------------------------------------------------
 * The site address this page tells the API it was opened at (#322, #938).
 *
 * Each exercise has its own site address, but all of them share ONE API address, so the
 * API cannot tell from its own address which exercise a call is for. The page therefore
 * names the address in the browser's address bar, and the API resolves the exercise from
 * it. The page never names an exercise: it does not know or choose one (COR-004).
 *
 * It is a request, not a proof. The API still refuses a session that belongs to another
 * exercise (COR-001).
 *
 * OFF unless the build sets `VITE_SEND_SITE_ADDRESS` to exactly `true`. An address that is
 * not stored on an exercise resolves to nothing, never to a default, so the switch is
 * turned on only once every site address in use is stored.
 */

/** Header that names the site on REST calls. Mirrors the API's `RequestedSite.HeaderName`. */
export const SITE_HEADER = 'X-Pulse-Site'

/** Query parameter that names it on the live feed. Mirrors `RequestedSite.QueryParameterName`. */
export const SITE_QUERY_PARAM = 'pulse_site'

/** The host name this page was opened at, or `null` when the build does not send it. */
export function currentSiteAddress(): string | null {
  if (import.meta.env.VITE_SEND_SITE_ADDRESS !== 'true') return null
  return typeof window === 'undefined' ? null : window.location.hostname
}

/**
 * features/weather/pages/productPageModel.ts
 * ---------------------------------------------------------------------------
 * The permalink page's pure model (weather-source story 09, #760; WX-010, D4-010, COR-053,
 * XC-010). No React, no clock: the caller passes the scenario "now". Four decisions live here so
 * they are unit-tested apart from the markup:
 *
 *  1. STANDING: where the product stands. It mirrors story 03 "Rules the client mirrors" through
 *     the SAME function the site home uses (`alertDisplayState`):
 *       - `cancelled` and `supersededBy != null` are STICKY (never recomputed from the window),
 *       - a `cancel` product is a NOTICE, never in force,
 *       - otherwise pending / active / expired are recomputed from the window as instants, but
 *         ONLY when the caller has a real scenario clock (`scenarioNow` non-null); with none, the
 *         server's state stands. A wall-mirroring clock is NOT a scenario clock (COR-053).
 *     When there is no row: with a CONFIRMED site read the server does not list the product, which
 *     means it is not in force now (`not-current`; `expired` / `notice` still win when the window
 *     ended or it is a cancel). With NO confirmed read (failed, zone gone) the page cannot know
 *     whether it was cancelled or replaced, so it claims nothing (`unconfirmed`). It NEVER says
 *     "in effect" for a product it could not place.
 *  2. LINKS: "Replaced by / Cancelled by" (from the site row's `supersededBy`) and "Updates /
 *     Upgrades / Cancels" (from the payload's `supersedesPermalink`), by host-relative permalink
 *     only, with the other product's headline when the listing carries it.
 *  3. ZONE NAMES: resolved from the zones list; a slug the list no longer carries (a soft-deleted
 *     zone is not in the participant list) keeps a readable name made from the slug.
 *  4. REVISIONS: the visible ones only (`update` / `correction`), oldest first by number.
 *
 * World: participant. Data only.
 */

import type { ContentRevisionDto } from '@/features/channels/contract'
import type {
  WeatherProductDto,
  WeatherSiteProductDto,
  WeatherZoneDto,
} from '@/features/weather/contract'
import { alertDisplayState } from '../components/site/alertsModel'

export type StandingKind =
  | 'active'
  | 'pending'
  | 'expired'
  | 'cancelled'
  | 'replaced'
  | 'notice'
  | 'not-current'
  | 'unconfirmed'

export interface ProductStanding {
  readonly kind: StandingKind
  /** `pending` under a real scenario clock: milliseconds until the effective instant. */
  readonly countdownMs: number | null
}

export interface StandingInput {
  readonly product: Pick<WeatherProductDto, 'id' | 'permalink' | 'headline' | 'publishedScenarioTime'> & {
    readonly payload: Pick<
      WeatherProductDto['payload'],
      'productType' | 'action' | 'effectiveScenarioTime' | 'expiresScenarioTime'
    >
  }
  /** This product's row in the site read, or null (see `siteConfirmed`). */
  readonly row: WeatherSiteProductDto | null
  /**
   * A CONFIRMED site read of the product's zone was obtained. With no row, that means the server
   * does not list the product: it is not in force now (see `productStanding`).
   */
  readonly siteConfirmed: boolean
  /** A real scenario instant, or null (no scenario clock: the server's state stands). */
  readonly scenarioNow: Date | null
}

/** Where `product` stands. */
export function productStanding(
  { product, row, siteConfirmed, scenarioNow }: StandingInput,
): ProductStanding {
  const { payload } = product
  if (row !== null) {
    // The item's own (freshly confirmed) payload and the row's server state / supersession.
    const display = alertDisplayState(
      {
        summary: {
          id: product.id,
          permalink: product.permalink,
          headline: product.headline,
          publishedScenarioTime: product.publishedScenarioTime,
          payload,
        },
        state: row.state,
        supersededBy: row.supersededBy,
      },
      scenarioNow,
    )
    const countdownMs = display === 'pending' && scenarioNow !== null
      ? Date.parse(payload.effectiveScenarioTime) - scenarioNow.getTime()
      : null
    return {
      kind: display,
      countdownMs: countdownMs !== null && Number.isFinite(countdownMs) ? countdownMs : null,
    }
  }
  if (payload.action === 'cancel') return { kind: 'notice', countdownMs: null }
  if (scenarioNow !== null && scenarioNow.getTime() >= Date.parse(payload.expiresScenarioTime)) {
    return { kind: 'expired', countdownMs: null }
  }
  // A confirmed read that does not list the product: the server's current group is never bounded
  // (WeatherReadService step 1 loads every published, at-or-before-now product still in force or
  // pending, and SiteOrder never caps the current group), so a product in force for this zone is
  // always listed. Not listed therefore means NOT IN FORCE NOW: ended, cancelled or superseded
  // past the historic cap of 10, or published after scenario now (a backward jump, D-03-4). That
  // is a calm "not among the current alerts", never "in effect". Without a confirmed read the page
  // cannot say either way: unconfirmed.
  return { kind: siteConfirmed ? 'not-current' : 'unconfirmed', countdownMs: null }
}

/** The product's row in a site read: the same id AND permalink, else null. */
export function findProductRow(
  rows: readonly WeatherSiteProductDto[],
  product: Pick<WeatherProductDto, 'id' | 'permalink'>,
): WeatherSiteProductDto | null {
  return rows.find(
    row => row.summary.permalink === product.permalink && row.summary.id === product.id,
  ) ?? null
}

/**
 * A weather permalink the page may link to: exactly `/weather/{outlet}/{slug}`, host-relative
 * (FC-9.3). Anything else (a scheme, a host, `//`, backslashes, traversal, extra segments) is not
 * linked.
 */
export function safeWeatherPermalink(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  return /^\/weather\/[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/.test(value) ? value : null
}

export interface RelatedLink {
  readonly key: string
  readonly permalink: string
  /** The whole link text, e.g. "Upgrades Tornado Watch for ...". */
  readonly text: string
}

const BACKWARD: Readonly<Record<string, { readonly verb: string; readonly fallback: string }>> = {
  update: { verb: 'Updates', fallback: 'Updates an earlier product' },
  upgrade: { verb: 'Upgrades', fallback: 'Upgrades an earlier product' },
  cancel: { verb: 'Cancels', fallback: 'Cancels an earlier product' },
}

/**
 * The supersession links: what this product replaces (its own payload) and what replaced it (the
 * confirmed site row). The other product's headline comes from the listing when it is there.
 */
export function relatedLinks(
  product: Pick<WeatherProductDto, 'payload'>,
  row: WeatherSiteProductDto | null,
  listing: readonly WeatherSiteProductDto[],
): RelatedLink[] {
  const headlineOf = (permalink: string): string | null =>
    listing.find(entry => entry.summary.permalink === permalink)?.summary.headline ?? null
  const links: RelatedLink[] = []

  const forward = row?.supersededBy ?? null
  const forwardHref = safeWeatherPermalink(forward?.permalink)
  if (forward !== null && forwardHref !== null) {
    const verb = forward.action === 'cancel' ? 'Cancelled by' : 'Replaced by'
    const headline = headlineOf(forwardHref)
    links.push({
      key: `by:${forwardHref}`,
      permalink: forwardHref,
      text: headline === null
        ? `${verb} a newer product`
        : `${verb} ${headline}`,
    })
  }

  const { action, supersedesPermalink } = product.payload
  const backwardHref = safeWeatherPermalink(supersedesPermalink)
  const phrase = BACKWARD[action]
  if (backwardHref !== null && phrase !== undefined) {
    const headline = headlineOf(backwardHref)
    links.push({
      key: `of:${backwardHref}`,
      permalink: backwardHref,
      text: headline === null ? phrase.fallback : `${phrase.verb} ${headline}`,
    })
  }
  return links
}

/** `harbor-point` -> `Harbor Point`: the fallback name for a zone the participant list lacks. */
export function titleizeSlug(slug: string): string {
  return slug
    .split('-')
    .filter(word => word !== '')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/**
 * The names of the product's zones, in the product's order. A slug missing from the list (the zone
 * was soft-deleted after publish, XC-010) keeps a readable name instead of vanishing.
 */
export function zoneNamesFor(
  slugs: readonly string[],
  zones: readonly WeatherZoneDto[] | undefined,
): string[] {
  return slugs.map(slug => zones?.find(zone => zone.slug === slug)?.name ?? titleizeSlug(slug))
}

/**
 * The zones whose site read can carry the product, in the product's order: those the zones list
 * still has, or all of them when the list is unavailable (the status hook then moves on past a
 * zone that answers a bare 404).
 */
export function statusZoneCandidates(
  slugs: readonly string[],
  zones: readonly WeatherZoneDto[] | undefined,
): string[] {
  if (zones === undefined) return [...slugs]
  return slugs.filter(slug => zones.some(zone => zone.slug === slug))
}

/** The revisions a participant sees: `update` and `correction`, oldest first (by number). */
export function visibleRevisions(revisions: readonly ContentRevisionDto[]): ContentRevisionDto[] {
  return revisions
    .filter(revision => revision.kind === 'update' || revision.kind === 'correction')
    .sort((a, b) => a.number - b.number)
}

/** The note text, trimmed; null for an absent or blank note. */
export function revisionNote(revision: ContentRevisionDto): string | null {
  const text = revision.note?.trim() ?? ''
  return text === '' ? null : text
}

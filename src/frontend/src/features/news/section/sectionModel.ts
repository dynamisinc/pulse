/**
 * features/news/section/sectionModel.ts
 * ---------------------------------------------------------------------------
 * Pure logic for the outlet section pages (news story 16; NWS-001, NWS-003, XC-001/002).
 * No React, no fetching.
 *
 * SLUG -> CATEGORY. Section links are built by `newsSectionPath(outlet, category)`: the outlet's
 * own category display name, trimmed, `encodeURIComponent`-ed as ONE path segment (so spaces are
 * `%20` and a `/` inside a name is `%2F`). The router hands the `:category` param back DECODED.
 * `resolveSectionCategory` then matches it against the outlet's CONFIGURED categories
 * (`OutletDto.categories`):
 *   - both sides trimmed and NFC-normalized;
 *   - an exact match wins; otherwise a case-insensitive one (the router matches paths
 *     case-insensitively and the server's category filter is case-insensitive too, so
 *     `/section/local` is the same section as `/section/Local`);
 *   - the result is the outlet's own spelling, which is what the page shows, what marks the nav
 *     entry current and what the list is filtered by;
 *   - anything else (an empty or blank segment, a name the outlet does not configure) is `null`:
 *     the participant not-found, indistinguishable from an unknown outlet.
 *
 * WHY THE CONFIGURED SET, not "categories seen in content": the story's AC names
 * `OutletDto.categories`, the masthead nav lists exactly that set, and a section must not appear
 * or vanish as stories publish and retract (a retraction would turn a page into a not-found, and
 * a mistyped category on one inject would mint a page the outlet never had). A configured
 * category with no stories yet is a real, found page with an empty state.
 *
 * World: participant. No UI.
 */

import { publishedNewestFirst, type HomeItem } from '../home'

const fold = (value: string): string => value.trim().normalize('NFC')

/** The outlet's own spelling of the section named by a decoded route param, or `null`. */
export function resolveSectionCategory(
  categories: readonly string[],
  param: string,
): string | null {
  const wanted = fold(param)
  if (wanted === '') return null
  // The returned name is the configured one, only trimmed (as `SectionNav` labels its entries),
  // so the nav marks the same entry current; NFC is for comparing only.
  const configured = categories.map(category => category.trim()).filter(category => category !== '')
  const exact = configured.find(category => fold(category) === wanted)
  if (exact !== undefined) return exact
  const lower = wanted.toLowerCase()
  return configured.find(category => fold(category).toLowerCase() === lower) ?? null
}

/** The section page's document title: `{Section} | {Outlet}`. */
export function sectionTitle(category: string, outletName: string): string {
  return `${category} | ${outletName}`
}

/** True when a story's category is this section (trimmed, case-insensitive, like the server). */
export function inSection(item: Pick<HomeItem, 'category'>, category: string): boolean {
  return fold(item.category ?? '').toLowerCase() === fold(category).toLowerCase()
}

/**
 * The section's stories: published only, de-duplicated by id, newest first (the home's
 * `publishedNewestFirst`), and only this category. The container's list is already filtered by
 * the server; this is the defensive filter (a stray row from a bad merge must not render).
 */
export function selectSectionStories(
  items: readonly HomeItem[],
  category: string,
): readonly HomeItem[] {
  return publishedNewestFirst(items).filter(item => inSection(item, category))
}

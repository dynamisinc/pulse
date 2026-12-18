/**
 * Story 16 (#733): the pure section logic. How a decoded route param maps to one of the outlet's
 * configured categories, and which stories a section lists, in what order.
 */
import { describe, expect, it } from 'vitest'
import type { ChannelContentSummaryDto } from '@/features/channels'
import { matchNewsRoute } from '../routeTable'
import { newsSectionPath } from '../masthead'
import { inSection, resolveSectionCategory, selectSectionStories } from './sectionModel'

const CATEGORIES = ['Local', 'Weather', 'Public Safety', 'Roads/Transit', 'Café'] as const

describe('resolveSectionCategory: slug -> the outlet\'s own category', () => {
  it.each([
    ['Local', 'Local'],
    ['local', 'Local'],
    ['LOCAL', 'Local'],
    ['  Local ', 'Local'],
    ['Public Safety', 'Public Safety'],
    ['public safety', 'Public Safety'],
    ['Roads/Transit', 'Roads/Transit'],
    // NFC and NFD spellings of "Café" are the same section.
    ['Café', 'Café'],
  ])('%j -> %j', (param, expected) => {
    expect(resolveSectionCategory(CATEGORIES, param)).toBe(expected)
  })

  it.each([
    ['an unknown name', 'Sports'],
    ['an empty segment', ''],
    ['a blank segment', '   '],
    ['a prefix of a real one', 'Loc'],
    ['two real names joined', 'Local Weather'],
  ])('%s is not a section (null)', (_name, param) => {
    expect(resolveSectionCategory(CATEGORIES, param)).toBeNull()
  })

  it('an outlet with no configured categories has no sections, whatever the content says', () => {
    expect(resolveSectionCategory([], 'Local')).toBeNull()
  })

  it('an exact match wins over a case-insensitive one', () => {
    expect(resolveSectionCategory(['news', 'News'], 'News')).toBe('News')
    expect(resolveSectionCategory(['news', 'News'], 'news')).toBe('news')
  })

  it('returns the configured spelling trimmed (as the nav labels it), never the URL spelling', () => {
    expect(resolveSectionCategory(['  Local  '], 'local')).toBe('Local')
  })

  it.each(CATEGORIES)('round trip: the nav\'s link for %j routes back to the same section', category => {
    const href = newsSectionPath('newsline-7', category)
    const match = matchNewsRoute(href)
    expect(match.kind).toBe('section')
    if (match.kind !== 'section') return
    expect(match.outletSlug).toBe('newsline-7')
    expect(resolveSectionCategory(CATEGORIES, match.category)).toBe(category)
  })

  it('encodes a space as %20 and a slash as %2F, as one path segment', () => {
    expect(newsSectionPath('newsline-7', 'Public Safety')).toBe('/news/newsline-7/section/Public%20Safety')
    expect(newsSectionPath('newsline-7', 'Roads/Transit')).toBe('/news/newsline-7/section/Roads%2FTransit')
  })
})

const REF = { id: 'o-1', channelId: 'news', slug: 'newsline-7', name: 'Newsline 7', skinKey: 'newsline7' } as const

function story(n: number, over: Partial<ChannelContentSummaryDto> = {}): ChannelContentSummaryDto {
  return {
    id: `s-${n}`,
    channelId: 'news',
    kind: 'article',
    outlet: REF,
    slug: `story-${n}`,
    permalink: `/news/newsline-7/story-${n}`,
    state: 'published',
    headline: `Headline ${n}`,
    dek: null,
    kicker: null,
    category: 'Local',
    hero: null,
    publishedScenarioTime: `2026-12-02T10:${String(n).padStart(2, '0')}:00Z`,
    updatedScenarioTime: null,
    featured: false,
    payload: {},
    ...over,
  }
}

describe('selectSectionStories: filtering and ordering', () => {
  it('lists only this category, newest first by scenario publish time', () => {
    const items = [
      story(1),
      story(5, { category: 'Weather' }),
      story(3),
      story(9, { category: null }),
      story(7),
    ]
    expect(selectSectionStories(items, 'Local').map(item => item.id)).toEqual(['s-7', 's-3', 's-1'])
  })

  it('matches the category trimmed and case-insensitively (the server\'s rule)', () => {
    const items = [story(1, { category: ' local ' }), story(2, { category: 'LOCAL' })]
    expect(selectSectionStories(items, 'Local').map(item => item.id)).toEqual(['s-2', 's-1'])
  })

  it('drops drafts, scheduled, retracted shapes, duplicates and unsafe permalinks', () => {
    const items = [
      story(1),
      story(1, { headline: 'duplicate' }),
      story(2, { state: 'draft' as never }),
      story(3, { state: 'scheduled' as never }),
      story(4, { state: 'retracted' as never }),
      story(5, { permalink: 'https://evil.example/x' }),
      story(6),
    ]
    const ids = selectSectionStories(items, 'Local').map(item => item.id)
    expect(ids).toEqual(['s-6', 's-1'])
    expect(selectSectionStories(items, 'Local')[1]?.headline).toBe('Headline 1')
  })

  it('ties keep the server order (stable sort)', () => {
    const same = '2026-12-02T10:00:00Z'
    const items = [
      story(1, { publishedScenarioTime: same }),
      story(2, { publishedScenarioTime: same }),
    ]
    expect(selectSectionStories(items, 'Local').map(item => item.id)).toEqual(['s-1', 's-2'])
  })

  it('inSection treats a missing category as no section', () => {
    expect(inSection({ category: null }, 'Local')).toBe(false)
    expect(inSection({ category: 'Local' }, 'local')).toBe(true)
  })
})

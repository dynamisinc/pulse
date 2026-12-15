/** Story 15 AC "Stream merge": the pure cache merges behind the live list / item. */

import { describe, expect, it } from 'vitest'
import { MOCK_PUBLISHED_ARTICLE } from '../mocks'
import { summary, retractedFrame, revisedFrame } from './dataTestUtils'
import {
  applyRevised,
  insertPublished,
  matchesFilters,
  publishAction,
  removeRetracted,
  retractContent,
  type ContentListData,
} from './streamMerge'

function data(
  pages: ReturnType<typeof summary>[][],
  lastCursor: string | null = null,
): ContentListData {
  return {
    pageParams: pages.map((_, i) => (i === 0 ? null : `c${i}`)),
    pages: pages.map((items, i) => ({
      items,
      nextCursor: i === pages.length - 1 ? lastCursor : `c${i + 1}`,
    })),
  }
}

const newer = (over = {}) => summary({ publishedScenarioTime: '2026-12-02T15:00:00Z', ...over })
const older = (over = {}) => summary({ publishedScenarioTime: '2026-12-02T10:00:00Z', ...over })

describe('insertPublished', () => {
  it('inserts newest-first at its publishedScenarioTime position', () => {
    const a = newer()
    const b = older()
    const mid = summary({ publishedScenarioTime: '2026-12-02T12:00:00Z' })
    const next = insertPublished(data([[a, b]]), mid, {})
    expect(next.pages[0]?.items.map(i => i.id)).toEqual([a.id, mid.id, b.id])
  })

  it('dedupes by id (updates the row in place)', () => {
    const a = newer()
    const d = data([[a]])
    const again = { ...a, headline: 'Changed' }
    const next = insertPublished(d, again, {})
    expect(next.pages[0]?.items).toHaveLength(1)
    expect(next.pages[0]?.items[0]?.headline).toBe('Changed')
  })

  it('ignores items outside the list filters', () => {
    const d = data([[newer({ category: 'Local' })]])
    expect(insertPublished(d, newer({ category: 'Sports' }), { category: 'Local' })).toBe(d)
    expect(insertPublished(d, newer(), { outletSlug: 'other' })).toBe(d)
  })

  it('leaves an item older than a first page that has a later page to that page', () => {
    const d = data([[newer()]], 'more')
    expect(insertPublished(d, older(), {})).toBe(d)
    const last = data([[newer()]], null)
    expect(insertPublished(last, older(), {}).pages[0]?.items).toHaveLength(2)
  })

  it('never merges into a featured list (an ordering the client cannot reproduce)', () => {
    const d = data([[newer({ featured: true })]])
    expect(insertPublished(d, older({ featured: true }), { featured: true })).toBe(d)
    expect(insertPublished(d, older({ featured: false }), { featured: true })).toBe(d)
  })
})

describe('publishAction', () => {
  it('inserts into an unfiltered list and into the filtered outlet\'s own list', () => {
    expect(publishAction(newer(), {})).toBe('insert')
    expect(publishAction(newer(), { outletSlug: 'newsline-7' })).toBe('insert')
  })

  it('invalidates on a featured list, featured item or not (featured is an ordering)', () => {
    expect(publishAction(newer({ featured: false }), { featured: true })).toBe('invalidate')
    expect(publishAction(newer({ featured: true }), { featured: true })).toBe('invalidate')
  })

  it('invalidates an item from another outlet on an outlet-filtered list (could be a child)', () => {
    expect(publishAction(newer(), { outletSlug: 'wire-room' })).toBe('invalidate')
  })

  it('ignores a category mismatch, comparing trimmed and case-insensitively', () => {
    expect(publishAction(newer({ category: 'Sports' }), { category: 'Local' })).toBe('ignore')
    expect(publishAction(newer({ category: ' local ' }), { category: 'Local' })).toBe('insert')
    expect(publishAction(newer({ category: null }), { category: 'Local' })).toBe('ignore')
  })
})

describe('applyRevised / removeRetracted', () => {
  it('overwrites headline, dek and the Updated stamp in place', () => {
    const a = newer()
    const next = applyRevised(data([[a]]), revisedFrame(a))
    expect(next.pages[0]?.items[0]).toMatchObject({
      headline: 'Rewritten headline',
      dek: 'New dek',
      updatedScenarioTime: '2026-12-02T15:20:00Z',
    })
  })

  describe('payload (breaking) on a revise', () => {
    const payloadOf = (d: ContentListData) => d.pages[0]?.items[0]?.payload
    const breaking = (text: string | null) => ({ breaking: text === null ? null : { text } })

    it('sets breaking on a row that had none', () => {
      const a = newer({ payload: breaking(null) })
      const next = applyRevised(data([[a]]), revisedFrame(a, { payload: breaking('Levee breach') }))
      expect(payloadOf(next)).toEqual({ breaking: { text: 'Levee breach' } })
    })

    it('changes breaking text', () => {
      const a = newer({ payload: breaking('Levee breach') })
      const next = applyRevised(data([[a]]), revisedFrame(a, { payload: breaking('Levee holding') }))
      expect(payloadOf(next)).toEqual({ breaking: { text: 'Levee holding' } })
    })

    it('clears breaking (breaking: null), by id on a later page too', () => {
      const a = newer({ payload: breaking('Levee breach') })
      const d = data([[newer()], [a]], null)
      const next = applyRevised(d, revisedFrame(a, { payload: breaking(null) }))
      expect(next.pages[1]?.items[0]?.payload).toEqual({ breaking: null })
    })

    it('a frame WITHOUT payload (an API that predates it) leaves the row payload alone', () => {
      const a = newer({ payload: breaking('Levee breach') })
      const { payload: _omitted, ...bare } = revisedFrame(a)
      const next = applyRevised(data([[a]]), bare)
      expect(payloadOf(next)).toEqual({ breaking: { text: 'Levee breach' } })
      expect(next.pages[0]?.items[0]?.headline).toBe('Rewritten headline')
    })
  })

  it('returns the same reference when the id is not in the list', () => {
    const d = data([[newer()]])
    expect(applyRevised(d, revisedFrame(newer()))).toBe(d)
    expect(removeRetracted(d, 'nope')).toBe(d)
  })

  it('removes a retracted row from any page', () => {
    const a = newer()
    const b = older()
    const next = removeRetracted(data([[a], [b]]), b.id)
    expect(next.pages[1]?.items).toEqual([])
    expect(next.pages[0]?.items).toEqual([a])
  })
})

describe('retractContent', () => {
  it('swaps the published item for a tombstone without headline or body', () => {
    const frame = retractedFrame(MOCK_PUBLISHED_ARTICLE)
    const next = retractContent(MOCK_PUBLISHED_ARTICLE, frame)
    expect(next).toEqual({
      id: MOCK_PUBLISHED_ARTICLE.id,
      channelId: 'news',
      kind: 'article',
      outlet: MOCK_PUBLISHED_ARTICLE.outlet,
      slug: MOCK_PUBLISHED_ARTICLE.slug,
      permalink: MOCK_PUBLISHED_ARTICLE.permalink,
      state: 'retracted',
      retractedScenarioTime: '2026-12-02T16:00:00Z',
    })
    expect(next).not.toHaveProperty('headline')
    expect(next).not.toHaveProperty('bodyHtml')
  })

  it('leaves a different item alone', () => {
    expect(retractContent(MOCK_PUBLISHED_ARTICLE, { ...retractedFrame(MOCK_PUBLISHED_ARTICLE), id: 'other' })).toBe(
      MOCK_PUBLISHED_ARTICLE,
    )
  })
})

describe('matchesFilters', () => {
  it('accepts everything with no filters', () => {
    expect(matchesFilters(summary(), {})).toBe(true)
  })
})

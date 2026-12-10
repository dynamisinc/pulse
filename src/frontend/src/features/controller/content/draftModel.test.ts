/**
 * features/controller/content/draftModel.test.ts
 * ---------------------------------------------------------------------------
 * Pure unit tests of the editor's working-copy helpers: the blank draft, the item -> write-body
 * round trip, "is it worth auto-creating", the ONE featured-rank rule (draft and published path),
 * and the background-only test that decides whether a revise moves the Updated stamp (M-4).
 */
import { describe, expect, it } from 'vitest'
import { contentMockControls, resetContentMock } from './contentMock'
import {
  RANK_MESSAGE,
  blankDraft,
  changedFields,
  isCreatable,
  isBackgroundOnlyChange,
  parseRank,
  toWriteRequest,
} from './draftModel'
import { DRAFT_ID, serverItem } from './contentTestKit'

resetContentMock()

describe('blankDraft / isCreatable', () => {
  it('starts empty at version 0 and is not creatable until it has an outlet and a headline', () => {
    const blank = blankDraft('article', '')
    expect(blank.version).toBe(0)
    expect(blank.featuredRank).toBeNull()
    expect(isCreatable(blank)).toBe(false)
    expect(isCreatable({ ...blank, outletId: 'o1' })).toBe(false)
    expect(isCreatable({ ...blank, headline: 'H' })).toBe(false)
    expect(isCreatable({ ...blank, outletId: 'o1', headline: '   ' })).toBe(false)
    expect(isCreatable({ ...blank, outletId: 'o1', headline: 'H' })).toBe(true)
  })
})

describe('toWriteRequest', () => {
  it('reproduces the item (PUT-replace round trip) including the concurrency token', () => {
    resetContentMock()
    const item = serverItem(DRAFT_ID)
    const body = toWriteRequest(item)
    expect(body).toMatchObject({
      kind: item.kind,
      outletId: item.outlet.id,
      headline: item.headline,
      bodyHtml: item.bodyHtml,
      featuredRank: item.featuredRank,
      background: item.background,
      version: item.version,
    })
    expect(changedFields(item, body)).toEqual([])
  })
})

describe('parseRank', () => {
  it('reads blank as "no rank"', () => {
    expect(parseRank('')).toEqual({ rank: null, valid: true })
    expect(parseRank('   ')).toEqual({ rank: null, valid: true })
  })

  it('accepts positive whole numbers', () => {
    expect(parseRank('1')).toEqual({ rank: 1, valid: true })
    expect(parseRank(' 12 ')).toEqual({ rank: 12, valid: true })
  })

  it('refuses zero, negatives, fractions and non-numbers', () => {
    for (const bad of ['0', '-1', '1.5', 'abc', '1e', 'NaN', 'Infinity']) {
      expect(parseRank(bad)).toEqual({ rank: null, valid: false })
    }
    expect(RANK_MESSAGE).toMatch(/whole number, 1 or more/)
  })
})

describe('changedFields / isStaffOnlyChange', () => {
  const item = serverItem(DRAFT_ID)
  const same = toWriteRequest(item)

  it('ignores the version and key order inside the payload', () => {
    const saved = { ...item, payload: { a: 1, b: 2 } }
    expect(changedFields(saved, { ...same, payload: { b: 2, a: 1 }, version: 99 })).toEqual([])
  })

  it('lists exactly what differs', () => {
    expect(changedFields(item, { ...same, headline: 'New', background: true })).toEqual(['headline', 'background'])
  })

  it('is a background-only change only when the background tag is the one thing that differs', () => {
    expect(isBackgroundOnlyChange(item, { ...same, background: !item.background })).toBe(true)
  })

  it('a payload change is NOT staff-only (a payload can be participant-visible)', () => {
    expect(isBackgroundOnlyChange(item, { ...same, payload: { x: 1 } })).toBe(false)
    const both = { ...same, payload: { x: 1 }, background: !item.background }
    expect(isBackgroundOnlyChange(item, both)).toBe(false)
  })

  it('is not one when anything participant-visible changed, or when nothing changed', () => {
    const headlineToo = { ...same, headline: 'New', background: !item.background }
    expect(isBackgroundOnlyChange(item, headlineToo)).toBe(false)
    expect(isBackgroundOnlyChange(item, { ...same, bodyHtml: '<p>New</p>' })).toBe(false)
    expect(isBackgroundOnlyChange(item, same)).toBe(false)
  })

  it('never reads the server snapshot as mutated by the comparison', () => {
    const before = JSON.stringify(contentMockControls.snapshot())
    changedFields(item, { ...same, headline: 'x' })
    expect(JSON.stringify(contentMockControls.snapshot())).toBe(before)
  })
})

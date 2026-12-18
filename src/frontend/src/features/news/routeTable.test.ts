/**
 * Story 02 AC "Registration": matching is by SEGMENT COUNT, so no slug is reserved.
 */
import { describe, expect, it } from 'vitest'
import { matchNewsRoute } from './routeTable'

describe('matchNewsRoute (by segment count)', () => {
  it.each([
    ['/news', { kind: 'index' }],
    ['/news/', { kind: 'index' }],
    ['/news/newsline-7', { kind: 'home', outletSlug: 'newsline-7' }],
    ['/news/newsline-7/', { kind: 'home', outletSlug: 'newsline-7' }],
    ['/news/newsline-7/storm-update', {
      kind: 'article', outletSlug: 'newsline-7', contentSlug: 'storm-update',
    }],
    ['/news/newsline-7/section/Local', {
      kind: 'section', outletSlug: 'newsline-7', category: 'Local',
    }],
    ['/news/newsline-7/section/Local%20News', {
      kind: 'section', outletSlug: 'newsline-7', category: 'Local News',
    }],
  ])('%s', (path, expected) => {
    expect(matchNewsRoute(path)).toEqual(expected)
  })

  it('an article whose slug is "section" is an article (three segments), not a section', () => {
    expect(matchNewsRoute('/news/newsline-7/section')).toEqual({
      kind: 'article', outletSlug: 'newsline-7', contentSlug: 'section',
    })
  })

  it('an outlet whose slug is "section" or "news" is still an outlet home', () => {
    expect(matchNewsRoute('/news/section')).toEqual({ kind: 'home', outletSlug: 'section' })
    expect(matchNewsRoute('/news/news')).toEqual({ kind: 'home', outletSlug: 'news' })
  })

  it('an article slugged "section" can have a four-segment lookalike without confusion', () => {
    // /news/o/section/section is a section page for a category named "section".
    expect(matchNewsRoute('/news/o/section/section')).toEqual({
      kind: 'section', outletSlug: 'o', category: 'section',
    })
  })

  it('anything with more segments, or outside /news, is unknown', () => {
    expect(matchNewsRoute('/news/o/section/c/extra')).toEqual({ kind: 'unknown' })
    expect(matchNewsRoute('/news/o/a/b/c')).toEqual({ kind: 'unknown' })
    expect(matchNewsRoute('/portal/x')).toEqual({ kind: 'unknown' })
  })
})

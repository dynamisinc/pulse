/**
 * features/social/services/narrowLinkPreview.test.ts
 * ---------------------------------------------------------------------------
 * The wire link card is rebuilt key by key (XC-002); a malformed card is
 * dropped whole, and a permalink that is not an in-sim route is dropped
 * (channels-foundation story 18, Gate-1 M-2).
 */
import { describe, expect, it } from 'vitest'
import { inSimPermalink, narrowLinkPreview } from './narrowLinkPreview'

describe('narrowLinkPreview', () => {
  it('keeps the contract keys and drops anything else', () => {
    expect(
      narrowLinkPreview({
        title: 'Bridge closed',
        domain: 'Newsline 7',
        imageUrl: 'https://media.example.test/hero.jpg',
        permalink: '/news/newsline-7/bridge-closed',
        actingHumanId: 'human-ctl',
        origin: 'controller',
      }),
    ).toEqual({
      title: 'Bridge closed',
      domain: 'Newsline 7',
      imageUrl: 'https://media.example.test/hero.jpg',
      permalink: '/news/newsline-7/bridge-closed',
    })
  })

  it('treats null members as absent', () => {
    expect(narrowLinkPreview({ title: 'T', domain: 'D', imageUrl: null, permalink: null })).toEqual({
      title: 'T',
      domain: 'D',
    })
  })

  it.each([null, undefined, 'card', {}, { title: '', domain: 'D' }, { title: 'T' }, { title: 'T', domain: 'D', imageUrl: 7 }])(
    'drops a malformed card %j',
    value => {
      expect(narrowLinkPreview(value)).toBeUndefined()
    },
  )

  it('drops a permalink that is not an in-sim route but keeps the card', () => {
    expect(narrowLinkPreview({ title: 'T', domain: 'D', permalink: 'https://example.org/x' })).toEqual({
      title: 'T',
      domain: 'D',
    })
  })
})

describe('inSimPermalink', () => {
  it.each(['/news/newsline-7/bridge-closed', '/weather/nws-fulton/tornado-warning-2'])('accepts %j', path => {
    expect(inSimPermalink(path)).toBe(path)
  })

  it.each(['', '/news/a', '//news/a/b', '/news/a/b/c', '/News/a/b', 'news/a/b', '/news/a/b?x=1', 7])(
    'rejects %j',
    path => {
      expect(inSimPermalink(path)).toBeUndefined()
    },
  )
})

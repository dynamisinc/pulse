import { describe, expect, it } from 'vitest'
import { blankDraft } from '../draftModel'
import {
  MESSAGES,
  articleProblems,
  articleReadiness,
  bodyHasContent,
  figureMediaIds,
  plainText,
  readPayload,
  writePayload,
} from './articleModel'

const ready = {
  ...blankDraft('article', 'outlet-1'),
  headline: 'A headline',
  bodyHtml: '<p>Body</p>',
}

describe('articleReadiness', () => {
  it('is ready with a headline, an outlet and a body', () => {
    expect(articleReadiness(ready)).toEqual({ ready: true })
  })

  it('names every missing piece in plain words', () => {
    const result = articleReadiness({ ...ready, headline: '  ', outletId: '', bodyHtml: '<p> </p>' })
    expect(result.ready).toBe(false)
    expect(result.message).toBe(`${MESSAGES.headline} ${MESSAGES.outlet} ${MESSAGES.body}`)
  })

  it('a body of only a figure or an embedded post counts as a body', () => {
    expect(articleProblems({ ...ready, bodyHtml: '<figure data-media-id="a"><figcaption></figcaption></figure>' }))
      .toEqual([])
    expect(articleProblems({ ...ready, bodyHtml: '<pulse-post data-id="a"></pulse-post>' })).toEqual([])
  })

  it('an image with no (or blank) alt text blocks readiness, an attachment does not need one', () => {
    const media = (alt: string | null, role: 'hero' | 'inline' | 'attachment') =>
      ({ ...ready, media: [{ mediaId: 'm', role, alt }] })
    expect(articleProblems(media(null, 'hero'))).toEqual([MESSAGES.alt])
    expect(articleProblems(media('   ', 'inline'))).toEqual([MESSAGES.alt])
    expect(articleProblems(media('A road', 'inline'))).toEqual([])
    expect(articleProblems(media(null, 'attachment'))).toEqual([])
  })
})

describe('payload helpers', () => {
  it('reads what the server wrote and shows anything unreadable as empty', () => {
    expect(readPayload({ breaking: { text: 'b' }, dateline: { place: 'p', agency: 'a' }, slugCode: 's' }))
      .toEqual({ breaking: 'b', place: 'p', agency: 'a', slugCode: 's' })
    expect(readPayload({ breaking: 'oops', dateline: [], slugCode: 4 }))
      .toEqual({ breaking: '', place: '', agency: '', slugCode: '' })
  })

  it('writes the server\'s normalized shape and keeps keys it does not own', () => {
    expect(writePayload({ storyType: 'follow_up' }, { breaking: '', place: '', agency: '', slugCode: '' }))
      .toEqual({ storyType: 'follow_up', breaking: null, dateline: null })
    expect(writePayload({}, { breaking: 'b', place: 'p', agency: '', slugCode: 's' }))
      .toEqual({ breaking: { text: 'b' }, dateline: { place: 'p' }, slugCode: 's' })
  })

  it('strips the characters the server refuses and cuts to the limit in code points', () => {
    expect(plainText('a<b>c\u0000d\u202ee\u200bf\u2028g', 50)).toBe('abcdefg')
    expect(plainText('😀😀😀', 2)).toBe('😀😀')
  })
})

describe('body probes', () => {
  it('detects content and figure ids without running anything', () => {
    expect(bodyHasContent('')).toBe(false)
    expect(bodyHasContent('<p></p>')).toBe(false)
    expect(bodyHasContent('<p>x</p>')).toBe(true)
    expect(figureMediaIds('<figure data-media-id="a"></figure><p>x</p><figure data-media-id="b"></figure>'))
      .toEqual(['a', 'b'])
  })
})

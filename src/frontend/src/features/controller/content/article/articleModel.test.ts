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

describe('alt text is judged as the server judges it (sanitized, then trimmed)', () => {
  it.each([
    ['<b></b>', false],
    ['<b> </b>', false],
    ['   ', false],
    ['', false],
    [null, false],
    ['A flooded road', true],
    ['A <b>flooded</b> road', true],
  ])('%j -> ready %s', (alt, isReady) => {
    const draft = { ...ready, media: [{ mediaId: 'm', role: 'inline' as const, alt }] }
    expect(articleReadiness(draft).ready).toBe(isReady)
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
    // Invisible characters and script / style text are not content.
    expect(bodyHasContent('<p>\u200b\u00ad\u2060</p>')).toBe(false)
    expect(bodyHasContent('<p> <script>alert(1)</script><style>p{}</style></p>')).toBe(false)
    expect(bodyHasContent('<p>\u200bx</p>')).toBe(true)
    expect(figureMediaIds('<figure data-media-id="a"></figure><p>x</p><figure data-media-id="b"></figure>'))
      .toEqual(['a', 'b'])
  })
})

describe('plainText strips exactly what the server refuses (ArticlePayloadReader.IsInvisibleOrControl)', () => {
  // Built from the server's own list: IsControl, 00AD, 061C, 2028, 2029, FEFF, 200B-200F,
  // 2060-2064, 202A-202E, 2066-2069.
  const refused: number[] = []
  const add = (from: number, to: number = from) => {
    for (let c = from; c <= to; c += 1) refused.push(c)
  }
  add(0x00, 0x1f); add(0x7f, 0x9f)
  add(0x00ad); add(0x061c); add(0x2028); add(0x2029); add(0xfeff)
  add(0x200b, 0x200f); add(0x2060, 0x2064); add(0x202a, 0x202e); add(0x2066, 0x2069)
  const kept = [
    0x20, 0x41, 0xa0, 0xac, 0xae, 0x200a, 0x2010, 0x2065, 0x206a, 0x202f, 0x205f, 0xff00,
  ]

  it.each(refused.map(code => [code.toString(16).padStart(4, '0'), code] as const))(
    'removes U+%s',
    (_hex, code) => {
      expect(plainText(`a${String.fromCharCode(code)}b`, 10)).toBe('ab')
    },
  )

  it.each(kept.map(code => [code.toString(16).padStart(4, '0'), code] as const))(
    'keeps U+%s',
    (_hex, code) => {
      expect(plainText(`a${String.fromCharCode(code)}b`, 10)).toBe(`a${String.fromCharCode(code)}b`)
    },
  )
})

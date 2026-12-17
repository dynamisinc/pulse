/**
 * features/social/components/post/linkCardText.test.ts
 * ---------------------------------------------------------------------------
 * The permalink line a drawn card already shows is dropped from the text
 * (channels-foundation story 18, Gate-1 M-2); everything else is kept as written.
 */
import { describe, expect, it } from 'vitest'
import { textWithoutCardPermalink } from './linkCardText'

const PERMALINK = '/news/newsline-7/bridge-closed'
const CARD = { title: 'Bridge closed', domain: 'Newsline 7', permalink: PERMALINK }

describe('textWithoutCardPermalink', () => {
  it('drops the trailing permalink line when the card shows it', () => {
    expect(textWithoutCardPermalink(`Bridge closed\n${PERMALINK}`, CARD)).toBe('Bridge closed')
  })

  it('keeps the text when there is no card, or the card has no permalink', () => {
    const text = `Bridge closed\n${PERMALINK}`
    expect(textWithoutCardPermalink(text, undefined)).toBe(text)
    expect(textWithoutCardPermalink(text, { title: 'Bridge closed', domain: 'Newsline 7' })).toBe(text)
  })

  it('keeps the text when the last line is not the permalink', () => {
    const text = `Read this:\n${PERMALINK}\nthoughts?`
    expect(textWithoutCardPermalink(text, CARD)).toBe(text)
    expect(textWithoutCardPermalink('Bridge closed\n/news/other/item', CARD)).toBe(
      'Bridge closed\n/news/other/item',
    )
  })

  it('keeps a text that is only the permalink', () => {
    expect(textWithoutCardPermalink(PERMALINK, CARD)).toBe(PERMALINK)
  })
})

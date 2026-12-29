/**
 * features/social/messages/messages.css.test.ts
 * jsdom lays nothing out, so this pins the CSS rule itself: the scrolling panes
 * contain their absolutely positioned (visually hidden) text.
 */
import { describe, expect, it } from 'vitest'
import { readSrcFile } from '@/test/readSource'

const css = readSrcFile('features/social/messages/messages.module.css')

describe('messages.module.css', () => {
  it.each(['.scroller', '.listPane'])('%s is a containing block', selector => {
    const rule = new RegExp(`^\\${selector} \\{([^}]*)\\}`, 'm').exec(css)?.[1]
    expect(rule).toContain('position: relative;')
  })
})

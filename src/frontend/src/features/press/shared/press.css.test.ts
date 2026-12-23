/** Story 09 AC "Mobile-first", pinned from the stylesheet text (jsdom does no layout). */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const css = fs.readFileSync(path.resolve(__dirname, 'press.module.css'), 'utf8')
  .replace(/\r\n/g, '\n')
const base = css.slice(0, css.indexOf('\n@media'))

describe('press.module.css', () => {
  it('is a single column at 360px with wrapping text and no horizontal scroll', () => {
    expect(base).toMatch(/\.ground\s*\{[^}]*overflow-wrap:\s*anywhere/)
    expect(base).toMatch(/\.column\s*\{[^}]*min-width:\s*0/)
    expect(base).not.toMatch(/grid-template-columns|overflow-x:\s*scroll/)
    expect(base).not.toMatch(/(?<![-\w])width:\s*[4-9]\d\dpx/)
  })

  it('W-1: the new-releases pill is fixed out of flow, so it never moves the list', () => {
    const pill = /\.heldPill\s*\{([^}]*)\}/.exec(base)?.[1] ?? ''
    expect(pill).toMatch(/position:\s*fixed/)
    expect(pill).toContain('bottom: calc(var(--pulse-chrome-bottom, 0px) + 16px)')
    expect(pill).toMatch(/z-index:\s*\d+/)
    expect(css).not.toMatch(/\.heldPill[^}]*position:\s*(sticky|static|relative)/)
  })

  it('makes the attachment a full-width tap target and the filter fit the column', () => {
    expect(base).toMatch(/\.attachment\s*\{[^}]*width:\s*100%;[^}]*min-height:\s*56px/)
    expect(base).toMatch(/\.select\s*\{[^}]*max-width:\s*100%/)
  })

  it('keeps the letterhead compact in rows and gives 44px targets on touch', () => {
    expect(base).toMatch(/\.compact \.monogram\s*\{[^}]*width:\s*28px/)
    const coarse = css.slice(css.indexOf('\n@media (pointer: coarse)'))
    for (const selector of ['.action', '.button', '.select', '.rowHeadline a']) {
      expect(coarse).toContain(selector)
    }
    expect(coarse).toMatch(/min-height:\s*44px/)
  })
})

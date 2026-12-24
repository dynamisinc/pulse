/**
 * Story 10 AC "Mobile-first" and "not colour alone", pinned from the stylesheet text (jsdom does
 * no layout): one column at 360px, 44px targets, the diff never depends on colour.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const css = fs.readFileSync(path.resolve(__dirname, 'approval.module.css'), 'utf8')
  .replace(/\r\n/g, '\n')
const base = css.slice(0, css.indexOf('\n@media'))

describe('approval.module.css', () => {
  it('has no fixed width or columns at the phone size; long words wrap', () => {
    expect(base).not.toMatch(/(^|[^-])width:\s*\d{3,}px/)
    expect(base).not.toContain('grid-template-columns')
    expect(base).toMatch(/\.ground\s*\{[^}]*overflow-wrap:\s*anywhere/)
  })

  it('keeps 44px targets', () => {
    expect(base).toMatch(/\.primary,\s*\.secondary\s*\{[^}]*min-height:\s*44px/)
    expect(base).toMatch(/\.badge,[^{]*\{[^}]*min-height:\s*44px/)
  })

  it('strikes removed text through and outlines added text', () => {
    expect(base).toMatch(/\.delText\s*\{[^}]*line-through/)
    expect(base).toMatch(/\.ins\s*\{[^}]*outline:/)
  })
})

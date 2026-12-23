/**
 * Story 07 AC "Mobile-first" and "targets >= 44px on coarse pointers", pinned from the stylesheet
 * text (jsdom does no layout). The 360px behaviour is the BASE rule set; wider screens only add.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(__dirname)
const css = fs.readFileSync(path.join(DIR, 'sheet.module.css'), 'utf8').replace(/\r\n/g, '\n')

/** The rules that apply before any min-width media query (the phone layout). */
const base = css.slice(0, css.indexOf('\n@media'))

describe('sheet.module.css', () => {
  it('is one column at the base size, with no horizontal scroll', () => {
    expect(base).toMatch(/\.layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(base).toMatch(/\.ground\s*\{[^}]*overflow-wrap:\s*anywhere/)
    expect(base).not.toMatch(/overflow-x:\s*scroll/)
  })

  it('makes the publish-panel slot a sticky bottom bar on a phone and a column from 960px', () => {
    expect(base).toMatch(
      /\.panel\s*\{[^}]*position:\s*sticky;[^}]*bottom:\s*var\(--pulse-chrome-bottom, 0px\)/,
    )
    const desktop = css.slice(css.indexOf('\n@media (min-width: 960px)'))
    expect(desktop).toMatch(
      /\.layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*740px\)\s*300px/,
    )
  })

  it('B-3: the toolbar is one compact scrollable row on a phone and wraps from 640px', () => {
    expect(base).toMatch(/\.toolbar\s*\{[^}]*flex-wrap:\s*nowrap;[^}]*overflow-x:\s*auto/)
    const wide = css.slice(css.indexOf('\n@media (min-width: 640px)'), css.indexOf('\n@media (min-width: 960px)'))
    expect(wide).toMatch(/\.toolbar\s*\{[^}]*flex-wrap:\s*wrap/)
  })

  it('gives every control a 44px target on coarse pointers', () => {
    const coarse = css.slice(css.indexOf('\n@media (pointer: coarse)'), css.indexOf('\n@media (min-width: 640px)'))
    for (const selector of ['.tool', '.pill', '.linkButton', '.retry', '.releasingAs', '.linkInput', '.altInput', '.contactField', '.plainInput', '.headline']) {
      expect(coarse).toContain(selector)
    }
    expect(coarse).toMatch(/min-height:\s*44px/)
    expect(coarse).toMatch(/min-width:\s*44px/)
  })

  it('W-6: inputs are 16px or more on touch screens so iOS does not zoom on focus', () => {
    const coarse = css.slice(css.indexOf('\n@media (pointer: coarse)'), css.indexOf('\n@media (min-width: 640px)'))
    expect(coarse).toMatch(/font-size:\s*max\(16px,/)
    for (const selector of ['.plainInput', '.altInput', '.contactField', '.linkInput']) {
      expect(coarse).toContain(selector)
    }
  })

  it('draws every colour from the skin variables (no hard-coded brand colours beyond fallbacks)', () => {
    const declarations = css.split('\n').filter(line => /^\s+(color|background|border[\w-]*):/.test(line))
    const hardCoded = declarations.filter(
      line => /#[0-9a-f]{3,8}\b/i.test(line) && !/var\(--pulse-skin/.test(line),
    )
    expect(hardCoded).toEqual([])
  })
})

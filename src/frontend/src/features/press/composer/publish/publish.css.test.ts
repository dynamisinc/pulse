/**
 * Story 08 AC "Mobile-first": the 360px layout and 44px coarse targets, pinned from the
 * stylesheet text (jsdom does no layout). The base rules are the phone; wider only adds.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const css = fs.readFileSync(path.resolve(__dirname, 'publish.module.css'), 'utf8')
  .replace(/\r\n/g, '\n')
const base = css.slice(0, css.indexOf('\n@media'))
const coarse = css.slice(
  css.indexOf('\n@media (pointer: coarse)'), css.indexOf('\n@media (min-width: 640px)'),
)

describe('publish.module.css', () => {
  it('keeps the primary action in view: the options scroll inside the bottom bar', () => {
    expect(base).toMatch(/\.options\s*\{[^}]*max-height:\s*34vh;[^}]*overflow-y:\s*auto/)
  })

  it('folds the options behind a disclosure on a phone; the desktop column is always open', () => {
    expect(base).toMatch(/\.options\[data-open='false'\]\s*\{[^}]*display:\s*none/)
    const desktop = css.slice(css.indexOf('\n@media (min-width: 960px)'))
    expect(desktop).toMatch(/\.options\[data-open='false'\]\s*\{[^}]*display:\s*block/)
    expect(desktop).toMatch(/\.toggle\s*\{[^}]*display:\s*none/)
  })

  it('restates the social post and the note with their line breaks', () => {
    expect(base).toMatch(/\.restateRow dd\s*\{[^}]*white-space:\s*pre-wrap/)
  })

  it('keeps the confirm sheet between the banners and below an alert', () => {
    expect(base).toMatch(/\.scrim\s*\{[^}]*--pulse-chrome-top[^}]*--pulse-alert-height/)
    expect(base).not.toMatch(/z-index:\s*\d{3,}/)
  })

  it('never scrolls sideways at 360px: no fixed widths, shrinkable fields', () => {
    expect(base).toMatch(/\.options\s*\{[^}]*overflow-x:\s*hidden/)
    expect(base).toMatch(/\.when,\s*\.textarea\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*0/)
    expect(base).not.toMatch(/(^|\s)(min-)?width:\s*[1-9]\d{2,}px/)
  })

  it('is a bottom sheet on a phone and a centred card from 640px', () => {
    expect(base).toMatch(/\.scrim\s*\{[^}]*align-items:\s*flex-end/)
    expect(css.slice(css.indexOf('\n@media (min-width: 640px)'))).toMatch(
      /\.scrim\s*\{[^}]*align-items:\s*center/,
    )
  })

  it('gives every control a 44px target and 16px inputs on coarse pointers', () => {
    for (const selector of ['.choice', '.toggle', '.primary', '.secondary', '.when', '.link']) {
      expect(coarse).toContain(selector)
    }
    expect(coarse).toMatch(/min-height:\s*44px/)
    expect(coarse).toMatch(/font-size:\s*max\(16px,/)
  })
})

/**
 * Story 07 CSS-text tests (jsdom does no layout; the stylesheets are read with Node's fs, as
 * `breaking.static.test.ts` does): the slot's well matches ArticleGrid's, the shared banner is
 * not padded twice on the home, the flag stays compact and clear of its neighbours, long labels
 * wrap, and the only generated content is the empty string.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(__dirname)
const read = (...parts: string[]) => fs.readFileSync(path.join(DIR, ...parts), 'utf8')
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')
const banner = strip(read('BreakingBanner.module.css'))
const slot = strip(read('BreakingSlot.module.css'))
const grid = strip(read('..', 'article', 'ArticleGrid.module.css'))

/** The declarations of the first rule whose selector list contains `selector` text. */
function rule(css: string, selector: string): string {
  const at = css.indexOf(selector)
  if (at < 0) throw new Error(`no rule for ${selector}`)
  return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at))
}
const declared = (block: string, prop: string) =>
  new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+);`).exec(block)?.[1]?.trim()

describe('the slot well repeats ArticleGrid\'s geometry', () => {
  it.each(['--news-well', '--news-body'])('%s has the same value', name => {
    expect(declared(rule(slot, '.well {'), name)).toBe(declared(rule(grid, '.grid {'), name))
  })

  it.each(['max-width', 'margin', 'width'])('%s matches the grid', prop => {
    expect(declared(rule(slot, '.well {'), prop)).toBe(declared(rule(grid, '.grid {'), prop))
  })

  it('has 16px side padding, and 24px from 768px, as the grid does', () => {
    expect(declared(rule(grid, '.grid {'), 'padding')).toMatch(/^0 16px/)
    expect(declared(rule(slot, '.well {'), 'padding')).toBe('0 16px')
    const gridTablet = grid.slice(grid.indexOf('@media (min-width: 768px)'))
    const slotTablet = slot.slice(slot.indexOf('@media (min-width: 768px)'))
    for (const css of [gridTablet, slotTablet]) {
      expect(css).toMatch(/padding-left:\s*24px/)
      expect(css).toMatch(/padding-right:\s*24px/)
      expect(css).toMatch(/justify-content:\s*center/)
      expect(css).toMatch(/minmax\(0,\s*var\(--news-body\)\)/)
    }
  })
})

describe('the shared banner is not padded or centred twice on the home', () => {
  it('carries no well, max-width cap on the banner itself, or auto margins', () => {
    const base = rule(banner, '.banner {')
    expect(base).not.toMatch(/--news-well|1140px|margin:[^;]*auto/)
    expect(declared(base, 'max-width')).toBeUndefined()
    expect(banner).not.toMatch(/--news-well|1140px/)
  })

  it('home code never imports the slot stylesheet', () => {
    const lead = read('LeadBreakingBanner.tsx') + read('renderLeadBreaking.tsx')
    expect(lead).not.toMatch(/^import[^\n]*BreakingSlot/m)
    expect(read('BreakingBanner.tsx')).not.toMatch(/^import[^\n]*BreakingSlot/m)
  })
})

describe('bleed and alignment per style', () => {
  it('bar and slug bleed colour on the slot and unpad the banner so text aligns', () => {
    expect(slot).toMatch(
      new RegExp(
        String.raw`\.slot\[data-breaking-style='bar'\],\s*`
        + String.raw`\.slot\[data-breaking-style='slug'\]\s*\{\s*background`,
      ),
    )
    const inner = rule(slot, ".slot[data-breaking-style='bar'] [data-breaking-banner]")
    expect(declared(inner, 'padding-inline')).toBe('0')
    expect(declared(inner, 'background')).toBe('transparent')
  })

  it('rule keeps its text on the edge (no inline padding) inside the well', () => {
    expect(declared(rule(banner, ".banner[data-breaking-style='rule'] {"), 'padding-inline'))
      .toBe('0')
  })
})

describe('slug keeps its heavy edge on the article, in the gutter', () => {
  it('draws the edge with a matching negative margin so the text stays on the head edge', () => {
    const edge = slot.lastIndexOf(".slot[data-breaking-style='slug'] [data-breaking-banner] {")
    const inner = slot.slice(slot.indexOf('{', edge) + 1, slot.indexOf('}', edge))
    expect(declared(inner, 'border-left')).toMatch(/solid/)
    expect(declared(inner, 'margin-left')).toBe('calc(var(--pulse-skin-space, 8px) * -1)')
    expect(declared(inner, 'border-left')).toMatch(/^calc\(var\(--pulse-skin-space, 8px\) \* 1\)/)
    expect(declared(rule(slot, ".slot[data-breaking-style='bar'] [data-breaking-banner]"), 'border-left'))
      .toBeUndefined()
  })
})

describe('label markers never shrink', () => {
  it('every ::before marker is flex: none', () => {
    const markers = [...banner.matchAll(/([^{}]*::before)\s*\{([^}]*)\}/g)]
    expect(markers).toHaveLength(3)
    for (const marker of markers) expect(declared(marker[2] ?? '', 'flex')).toBe('none')
  })
})

describe('rotated-flag stays compact and clear of its neighbours', () => {
  const flag = rule(banner, ".banner[data-breaking-style='rotated-flag'] {")

  it('is fit-content with a max-width inside the well', () => {
    expect(declared(flag, 'width')).toBe('fit-content')
    expect(declared(flag, 'max-width')).toMatch(/^min\(36rem,\s*calc\(100% - 4px\)\)$/)
  })

  it('has block margins at least the worst-case tilt offset, and a static tilt only', () => {
    // 36rem = 576px at 16px: 288 x sin(1.5deg) = 7.5px.
    const worst = (576 / 2) * Math.sin((1.5 * Math.PI) / 180)
    const margin = declared(flag, 'margin') ?? ''
    const block = Number(/^(\d+)px/.exec(margin)?.[1])
    expect(block).toBeGreaterThanOrEqual(Math.ceil(worst))
    expect(declared(flag, 'transform')).toBe('rotate(-1.5deg)')
    expect(banner + slot).not.toMatch(/@keyframes|animation|transition/)
  })
})

describe('long labels wrap', () => {
  it('the label shrinks and wraps instead of forcing horizontal scroll', () => {
    const label = rule(banner, '.label {')
    expect(declared(label, 'flex')).toBe('0 1 auto')
    expect(declared(label, 'min-width')).toBe('0')
    expect(declared(label, 'overflow-wrap')).toBe('anywhere')
  })

  it('the text wraps too and the banner row may wrap', () => {
    expect(declared(rule(banner, '.text {'), 'overflow-wrap')).toBe('anywhere')
    expect(declared(rule(banner, '.banner {'), 'flex-wrap')).toBe('wrap')
    expect(declared(rule(banner, '.banner {'), 'min-width')).toBe('0')
  })
})

describe('generated content', () => {
  it('is only ever the empty string (no platform text from CSS)', () => {
    const all = banner + slot
    const values = [...all.matchAll(/(?<![-\w])content\s*:\s*([^;]+);/g)].map(m => m[1]?.trim())
    expect(values.length).toBeGreaterThan(0)
    for (const value of values) expect(value).toMatch(/^(''|"")$/)
  })
})

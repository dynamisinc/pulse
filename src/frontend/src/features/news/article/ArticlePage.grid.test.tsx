/**
 * Story 04 AC "Grid": the rail flag, the rail label and the stylesheet TEXT (jsdom does no
 * layout, so the CSS is read off disk and pinned).
 *
 * NOT proven here, MANUAL real-browser checks pending a Playwright test with the channel mount
 * (story 02): no horizontal scroll at 320px, the measured 680 / 340 widths, and the skeleton's
 * no-layout-shift. See the folder README.
 */
import { describe, expect, it, vi } from 'vitest'
import { readSrcFile } from '@/test/readSource'
import { SKIN_BODY_SIZE } from '@/features/channels'
import { installScenarioClock } from './articleTestSetup'
import { ALL_SLOTS, OUTLET, SKINS, renderArticle } from './articleTestUtils'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

installScenarioClock()

const gridCss = readSrcFile('features/news/article/ArticleGrid.module.css')
const pageCss = readSrcFile('features/news/article/ArticlePage.module.css')
const stateCss = readSrcFile('features/news/article/states/states.module.css')
const headCss = readSrcFile('features/news/article/HeadBlock.module.css')

function grid(container: HTMLElement): HTMLElement {
  const el = container.querySelector<HTMLElement>('[data-article-grid]')
  if (el === null) throw new Error('no grid')
  return el
}

describe('rail flag', () => {
  it('layout.rail true and a rail supplied: the rail renders in the grid', () => {
    const { container } = renderArticle(ALL_SLOTS, SKINS[0]?.[1])
    expect(grid(container).dataset.rail).toBe('true')
    expect(container.querySelector('aside[data-article-slot="rail"]')).not.toBeNull()
  })

  it('layout.rail false: no rail, the body centres', () => {
    const { container } = renderArticle(ALL_SLOTS, SKINS[2]?.[1])
    expect(grid(container).dataset.rail).toBe('false')
    expect(container.querySelector('[data-article-slot="rail"]')).toBeNull()
  })

  it('layout.rail true but nothing supplied: no empty column', () => {
    const { container } = renderArticle({}, SKINS[0]?.[1])
    expect(grid(container).dataset.rail).toBe('false')
  })
})

/** The CSS text with `@media` preludes removed, so only declarations are searched. */
function declarations(css: string): string {
  return css.replace(/@media[^{]*\{/g, '{')
}

/** Every `grid-template-areas` value (whitespace collapsed), in source order. */
function areaStrings(css: string): string[] {
  return Array.from(css.matchAll(/grid-template-areas:([^;]+);/g))
    .map(match => (match[1] ?? '').replace(/\s+/g, ' ').trim())
}

describe('grid stylesheet (CSS text only: jsdom does no layout)', () => {
  it('declares the well, body and rail as custom properties', () => {
    expect(gridCss).toMatch(/--news-well:\s*1140px/)
    expect(gridCss).toMatch(/--news-body:\s*680px/)
    expect(gridCss).toMatch(/--news-rail:\s*340px/)
    expect(gridCss).toMatch(/max-width:\s*var\(--news-well\)/)
  })

  it('pins the exact grid-template-areas, and only at the wide breakpoint', () => {
    expect(areaStrings(gridCss)).toEqual(["'head .' 'hero hero' 'body rail' 'correction rail'"])
    const [base, tablet, wide] = gridCss.split(/@media/)
    expect(base).not.toMatch(/grid-template-areas/)
    expect(tablet).not.toMatch(/grid-template-areas/)
    expect(wide).toMatch(/^ \(min-width: 1116px\)/)
    expect(wide).toMatch(/grid-template-areas/)
  })

  it('one column below the rail breakpoint, with the rail beside the body from 1116px', () => {
    const base = gridCss.split('@media')[0] ?? ''
    expect(base).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(gridCss).toMatch(/@media \(min-width: 768px\)/)
    expect(gridCss).toMatch(
      new RegExp(
        '@media \\(min-width: 1116px\\)\\s*\\{\\s*\\.grid\\[data-rail=\'true\'\\]\\s*\\{\\s*'
        + 'grid-template-columns:\\s*minmax\\(0, var\\(--news-body\\)\\) minmax\\(0, var\\(--news-rail\\)\\)',
      ),
    )
    expect(gridCss).not.toMatch(/min-width: 1024px/)
  })

  it('never reorders the source (no order, grid-row, grid-column or reversed flow)', () => {
    for (const css of [gridCss, pageCss, stateCss, headCss]) {
      const code = declarations(css).replace(/grid-template-areas:[^;]+;/g, '')
      expect(code).not.toMatch(/(^|[\s;{])order:/)
      expect(code).not.toMatch(/grid-row|grid-column/)
      expect(code).not.toMatch(/-reverse/)
    }
  })

  it('puts no fixed min-width on the grid (only zero)', () => {
    for (const css of [gridCss, pageCss, headCss]) {
      const values = Array.from(declarations(css).matchAll(/(?:^|[\s;{])min-width:\s*([^;]+);/g))
        .map(match => (match[1] ?? '').trim())
      for (const value of values) expect(value).toBe('0')
    }
  })

  it('wraps long words and uses zero-minimum tracks (the 320px guard; measured manually)', () => {
    expect(gridCss).toMatch(/minmax\(0,/)
    expect(headCss).toMatch(/overflow-wrap:\s*anywhere/)
  })

  it('body text is at least 16px: the skin floor is fixed and states use it', () => {
    expect(SKIN_BODY_SIZE).toBe('max(1rem, 16px)')
    expect(stateCss).toMatch(/font-size:\s*var\(--pulse-skin-body-size/)
    expect(readSrcFile('features/news/body/ArticleBody.module.css')).toMatch(/--pulse-skin-body-size/)
  })

  it('the footer shares the body column when a rail is present', () => {
    expect(pageCss).toMatch(
      new RegExp(
        '@media \\(min-width: 1116px\\)[\\s\\S]*\\.footer\\[data-rail=\'true\'\\] \\.footerInner'
        + '\\s*\\{\\s*max-width:\\s*680px',
      ),
    )
  })
})

describe('rail label', () => {
  it('defaults to the outlet name and can be overridden', () => {
    const first = renderArticle(ALL_SLOTS, SKINS[0]?.[1])
    expect(first.container.querySelector('aside')?.getAttribute('aria-label')).toBe(
      `More from ${OUTLET.name}`,
    )
    first.unmount()
    const second = renderArticle({ ...ALL_SLOTS, railLabel: 'Related coverage' }, SKINS[0]?.[1])
    expect(second.container.querySelector('aside')?.getAttribute('aria-label')).toBe(
      'Related coverage',
    )
  })

  it('footer is flagged with the rail state', () => {
    const withRail = renderArticle(ALL_SLOTS, SKINS[0]?.[1])
    expect(withRail.container.querySelector('footer')?.dataset.rail).toBe('true')
    withRail.unmount()
    const noRail = renderArticle(ALL_SLOTS, SKINS[2]?.[1])
    expect(noRail.container.querySelector('footer')?.dataset.rail).toBe('false')
  })
})

describe('skip link hiding (browser finding: it was drawn over the shell nav)', () => {
  const rules = pageCss.match(/\.skip\s*\{[^}]*\}/g) ?? []
  const unfocused = rules[0] ?? ''
  const focused = pageCss.match(/\.skip:focus[^{]*\{[^}]*\}/)?.[0] ?? ''

  it('the unfocused rule hides with the clip pattern and has no offset-based hiding', () => {
    expect(unfocused).not.toBe('')
    expect(unfocused).not.toMatch(/\b(top|left|right|bottom)\s*:\s*-/)
    expect(unfocused).not.toMatch(/\b(top|left)\s*:/)
    expect(unfocused).toMatch(/clip-path:\s*inset\(50%\)/)
    expect(unfocused).toMatch(/width:\s*1px/)
  })

  it('focused, it is a static in-page block with a 44px target and an outline', () => {
    expect(focused).toMatch(/position:\s*static/)
    expect(focused).toMatch(/min-height:\s*44px/)
    expect(focused).toMatch(/outline:\s*3px/)
    expect(focused).not.toMatch(/\b(top|left):/)
  })

  it('no other news stylesheet hides anything with a negative top/left offset', () => {
    for (const file of [
      'features/news/home/OutletHome.module.css',
      'features/news/containers/containers.module.css',
      'features/news/article/states/states.module.css',
      'features/news/masthead/OutletMasthead.module.css',
      'features/news/masthead/SectionNav.module.css',
    ]) {
      expect(readSrcFile(file)).not.toMatch(/\b(top|left)\s*:\s*-\d/)
    }
  })
})

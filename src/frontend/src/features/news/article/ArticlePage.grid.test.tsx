/**
 * Story 04 AC "Grid": the rail flag, the DOM position of the rail, and the stylesheet values
 * (jsdom does no layout, so the CSS text is read off disk and pinned).
 */
import { describe, expect, it, vi } from 'vitest'
import { readSrcFile } from '@/test/readSource'
import { SKIN_BODY_SIZE } from '@/features/channels'
import { installScenarioClock } from './articleTestSetup'
import { ALL_SLOTS, SKINS, renderArticle } from './articleTestUtils'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

installScenarioClock()

const gridCss = readSrcFile('features/news/article/ArticleGrid.module.css')
const pageCss = readSrcFile('features/news/article/ArticlePage.module.css')
const stateCss = readSrcFile('features/news/article/states/states.module.css')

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

describe('grid stylesheet', () => {
  it('declares the well, body and rail as custom properties', () => {
    expect(gridCss).toMatch(/--news-well:\s*1140px/)
    expect(gridCss).toMatch(/--news-body:\s*680px/)
    expect(gridCss).toMatch(/--news-rail:\s*340px/)
    expect(gridCss).toMatch(/max-width:\s*var\(--news-well\)/)
  })

  it('is one column below 768px, with the rail beside the body from 1024px', () => {
    const base = gridCss.split('@media')[0] ?? ''
    expect(base).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(gridCss).toMatch(/@media \(min-width: 768px\)/)
    expect(gridCss).toMatch(
      /@media \(min-width: 1024px\)[\s\S]*\[data-rail='true'\][\s\S]*var\(--news-rail\)/,
    )
  })

  it('never reorders the source (no order property, no reversed flow)', () => {
    for (const css of [gridCss, pageCss, stateCss]) {
      expect(css).not.toMatch(/(^|[\s;{])order:/)
      expect(css).not.toMatch(/-reverse/)
    }
  })

  it('prevents horizontal scroll at 320px (zero-min tracks, wrapped long words)', () => {
    expect(gridCss).toMatch(/minmax\(0,/)
    expect(gridCss).toMatch(/min-width:\s*0/)
    expect(readSrcFile('features/news/article/HeadBlock.module.css')).toMatch(/overflow-wrap:\s*anywhere/)
  })

  it('body text is at least 16px: the skin floor is fixed and states use it', () => {
    expect(SKIN_BODY_SIZE).toBe('max(1rem, 16px)')
    expect(stateCss).toMatch(/font-size:\s*var\(--pulse-skin-body-size/)
    expect(readSrcFile('features/news/body/ArticleBody.module.css')).toMatch(/--pulse-skin-body-size/)
  })
})

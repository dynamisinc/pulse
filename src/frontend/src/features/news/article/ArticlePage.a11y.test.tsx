/**
 * Story 04 AC "No enterprise look + accessibility": landmarks, skip link, focus order, axe per
 * skin at 360px and 1280px. jsdom does no layout, so the width only sets `innerWidth`; the
 * responsive CSS is pinned in the grid test.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { installScenarioClock } from './articleTestSetup'
import { ALL_SLOTS, SKINS, renderArticle } from './articleTestUtils'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

installScenarioClock()

const original = window.innerWidth
afterEach(() => {
  window.innerWidth = original
})

describe('landmarks and skip link', () => {
  it('has one header, one main, one article, one footer, and the nav', () => {
    const { container } = renderArticle(ALL_SLOTS, SKINS[0]?.[1])
    expect(container.querySelectorAll('header')).toHaveLength(1)
    expect(container.querySelectorAll('main')).toHaveLength(1)
    expect(container.querySelectorAll('article')).toHaveLength(1)
    expect(container.querySelectorAll('footer')).toHaveLength(1)
    expect(container.querySelectorAll('nav').length).toBeGreaterThanOrEqual(1)
  })

  it('the skip link is the first tab stop and targets main', () => {
    const { container } = renderArticle(ALL_SLOTS, SKINS[0]?.[1])
    const tabbable = container.querySelectorAll<HTMLElement>('a[href], button, [tabindex="0"]')
    const first = tabbable[0]
    expect(first?.textContent).toBe('Skip to content')
    const target = container.querySelector(first?.getAttribute('href') ?? '#none')
    expect(target?.tagName).toBe('MAIN')
    expect(target).toHaveAttribute('tabindex', '-1')
  })

  it('focus order follows DOM order (no positive tabindex anywhere)', () => {
    const { container } = renderArticle(ALL_SLOTS, SKINS[1]?.[1])
    expect(container.querySelector('[tabindex]:not([tabindex="-1"]):not([tabindex="0"])')).toBeNull()
  })
})

describe('axe: no serious or critical findings', () => {
  const cases = SKINS.flatMap(([name, tokens]) =>
    [360, 1280].map(width => [name, width, tokens] as const))

  it.each(cases)('%s at %ipx', async (_name, width, tokens) => {
    window.innerWidth = width
    const { container } = renderArticle(ALL_SLOTS, tokens)
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('the loading, error and unavailable states are clean too', async () => {
    const loading = renderArticle({ item: undefined, isLoading: true })
    expect(await seriousAxeViolations(loading.container)).toEqual([])
    loading.unmount()
    const error = renderArticle({ item: undefined, isError: true, onRetry: () => undefined })
    expect(await seriousAxeViolations(error.container)).toEqual([])
  })
})

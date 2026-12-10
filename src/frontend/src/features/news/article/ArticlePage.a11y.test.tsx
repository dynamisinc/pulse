/**
 * Story 04 AC "No enterprise look + accessibility": landmarks, skip link, focus order, axe per
 * skin. jsdom does no layout or painting, so no viewport width is claimed here; the responsive
 * CSS text is pinned in the grid test and real widths are manual checks (README).
 */
import { describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { installScenarioClock } from './articleTestSetup'
import { ALL_SLOTS, MOCK_RETRACTED_RELEASE, SKINS, renderArticle } from './articleTestUtils'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

installScenarioClock()

describe('landmarks and skip link', () => {
  it('the skip link moves focus to main without touching the hash or history', async () => {
    window.location.hash = ''
    const { container } = renderArticle(ALL_SLOTS, SKINS[0]?.[1])
    const link = container.querySelector('a[href="#article-main"]') as HTMLElement
    await userEvent.click(link)
    expect(document.activeElement).toBe(container.querySelector('main'))
    expect(window.location.hash).toBe('')
  })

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

describe('axe: no serious or critical findings (jsdom: no layout, no contrast)', () => {
  it.each(SKINS)('%s', async (_name, tokens) => {
    const { container } = renderArticle(ALL_SLOTS, tokens)
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('the loading, error and unavailable states are clean too', async () => {
    const loading = renderArticle({ item: undefined, isLoading: true })
    expect(await seriousAxeViolations(loading.container)).toEqual([])
    loading.unmount()
    const error = renderArticle({ item: undefined, isError: true, onRetry: () => undefined })
    expect(await seriousAxeViolations(error.container)).toEqual([])
    error.unmount()
    const unavailable = renderArticle({ item: MOCK_RETRACTED_RELEASE })
    expect(await seriousAxeViolations(unavailable.container)).toEqual([])
    unavailable.unmount()
    const empty = renderArticle({ item: undefined })
    expect(await seriousAxeViolations(empty.container)).toEqual([])
  })
})

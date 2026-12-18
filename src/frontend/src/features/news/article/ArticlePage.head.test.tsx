/**
 * Story 04 ACs "Head block" and "Scenario time only (COR-053)".
 */
import { screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MOCK_REVISED_WEATHER_PRODUCT } from '@/features/channels/mocks'
import { installScenarioClock } from './articleTestSetup'
import { FULL_ARTICLE, SKINS, renderArticle } from './articleTestUtils'
import { formatByline } from './headModel'

const ctl = vi.hoisted(() => ({ timeZone: 'America/New_York' }))
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: ctl.timeZone }),
}))

installScenarioClock()

describe('head block', () => {
  it('the headline is the page\'s single h1; kicker and dek render around it', () => {
    const { container } = renderArticle()
    expect(container.querySelectorAll('h1')).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 1, name: FULL_ARTICLE.headline })).toBeInTheDocument()
    expect(screen.getByText('Storm watch')).toBeInTheDocument()
    expect(screen.getByText(FULL_ARTICLE.dek as string)).toBeInTheDocument()
    // The masthead name is not a second h1 on an article page.
    expect(container.querySelectorAll('h1')).toHaveLength(1)
  })

  it('omits an absent kicker and dek (no placeholder)', () => {
    const { container } = renderArticle({ item: { ...FULL_ARTICLE, kicker: null, dek: null } })
    expect(container.querySelector('[data-article-kicker]')).toBeNull()
    expect(container.querySelector('[data-article-dek]')).toBeNull()
  })

  it('formats the byline with skin.byline.format (staff, org and persona bylines)', () => {
    // Courier-Ledger: "By {name}, Staff Writer".
    renderArticle({}, SKINS[1]?.[1])
    expect(screen.getByText('By Dana Reyes, Staff Writer')).toBeInTheDocument()
  })

  it('an org byline is legal and used as authored', () => {
    renderArticle(
      { item: { ...FULL_ARTICLE, byline: { name: 'THE NATIONAL WIRE', personaId: null } } },
      SKINS[2]?.[1],
    )
    expect(screen.getByText('BY THE NATIONAL WIRE')).toBeInTheDocument()
  })

  it('an absent or blank byline renders nothing at all', () => {
    const { container, unmount } = renderArticle({ item: { ...FULL_ARTICLE, byline: null } })
    expect(container.querySelector('[data-article-byline]')).toBeNull()
    unmount()
    const blank = renderArticle({ item: { ...FULL_ARTICLE, byline: { name: '  ', personaId: null } } })
    expect(blank.container.querySelector('[data-article-byline]')).toBeNull()
    expect(formatByline(null, '{name}')).toBeNull()
    expect(formatByline({ name: 'A', personaId: null }, '')).toBe('A')
  })

  it('treats $-sequences in a byline name literally (no replacement patterns)', () => {
    expect(formatByline({ name: 'Cash $& Co $1', personaId: null }, 'By {name}, Staff'))
      .toBe('By Cash $& Co $1, Staff')
  })

  it('takes the wire dateline place from payload.dateline', () => {
    renderArticle()
    expect(screen.getByText(/FAIRHAVEN, Fulton County \(NW\)/)).toBeInTheDocument()
  })

  it('shows no place when the payload carries none or a non-string', () => {
    const { container } = renderArticle({ item: { ...FULL_ARTICLE, payload: { dateline: 42 } } })
    expect(container.querySelector('[data-article-place]')).toBeNull()
  })

  it('draws the kicker case from ext.news.kickerCase', () => {
    renderArticle({}, SKINS[2]?.[1])
    expect(screen.getByText('Storm watch')).toHaveAttribute('data-kicker-case', 'uppercase')
  })
})

describe('scenario time only (COR-053)', () => {
  it('renders the dateline in the exercise zone, never from the wall clock (2031 here)', () => {
    const { container } = renderArticle()
    // 2026-12-02T14:05:00Z in America/New_York.
    expect(within(container).getByText('Dec 2, 2026, 9:05 AM')).toBeInTheDocument()
    expect(container.textContent).not.toMatch(/2031/)
    expect(container.querySelector('time')).toHaveAttribute('datetime', FULL_ARTICLE.publishedScenarioTime)
  })

  it('follows the exercise time zone', () => {
    ctl.timeZone = 'America/Chicago'
    try {
      const { container } = renderArticle()
      expect(within(container).getByText('Dec 2, 2026, 8:05 AM')).toBeInTheDocument()
    } finally {
      ctl.timeZone = 'America/New_York'
    }
  })

  it('shows "Updated" only when updatedScenarioTime is present', () => {
    const none = renderArticle()
    expect(none.container.querySelector('[data-testid="scenario-dateline-updated"]')).toBeNull()
    none.unmount()
    const updated = renderArticle({
      item: {
        ...FULL_ARTICLE,
        updatedScenarioTime: MOCK_REVISED_WEATHER_PRODUCT.updatedScenarioTime,
      },
    })
    expect(updated.container.querySelector('[data-testid="scenario-dateline-updated"]')).not.toBeNull()
    expect(screen.getByText(/Updated/)).toBeInTheDocument()
  })

  it('the head block is the only place a time is drawn (one dateline)', () => {
    const { container } = renderArticle({ item: { ...FULL_ARTICLE, updatedScenarioTime: '2026-12-02T15:00:00Z' } })
    expect(container.querySelectorAll('[data-testid="scenario-dateline"]')).toHaveLength(1)
  })
})

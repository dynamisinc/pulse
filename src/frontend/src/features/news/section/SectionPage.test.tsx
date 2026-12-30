/**
 * Story 16 (#733): the presentational section page, rendered under <StrictMode> (the app runs
 * under it). One describe per acceptance criterion.
 *
 * "All four skins": the two REAL skins (Newsline 7, Courier-Ledger) plus fakes for the other
 * layout enums, as `home/OutletHome.test.tsx` does, until news 12 and 13 land.
 */
import { axeViolations } from '@/test/axe'
import { StrictMode } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readSrcFile } from '@/test/readSource'
import {
  NEUTRAL_SKIN_TOKENS,
  SkinScope,
  TABLOID_SKIN_KEY,
  type ChannelContentSummaryDto,
  type OutletDto,
  type OutletSkinTokens,
} from '@/features/channels'
import { pinScenarioClock, resetExerciseClock } from '@/features/channels/primitives/primitivesTestUtils'
import { tokens as NEWSLINE7_TOKENS, NEWSLINE7_SKIN_KEY } from '../skins/newsline7'
import { tokens as LEDGER_TOKENS, COURIER_LEDGER_SKIN_KEY } from '../skins/courier-ledger'
import { LATEST_PAGE_SIZE } from '../home'
import { SectionPage, type SectionPageProps } from '.'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

const OUTLET: OutletDto = {
  id: 'o-1',
  channelId: 'news',
  slug: 'metro-desk-9',
  name: 'Metro Desk 9',
  tagline: 'Your city, every hour.',
  parentOutletId: null,
  pairedPersonaId: null,
  logo: null,
  categories: ['Local', 'Weather', 'Public Safety'],
  skinKey: 'newsline7',
  skinOverrides: null,
  homeRoute: '/news/metro-desk-9',
}

const REF = { id: 'o-1', channelId: 'news', slug: 'metro-desk-9', name: 'Metro Desk 9', skinKey: 'newsline7' } as const

function story(n: number, over: Partial<ChannelContentSummaryDto> = {}): ChannelContentSummaryDto {
  const minute = String(n % 60).padStart(2, '0')
  const hour = String(Math.floor(n / 60) % 24).padStart(2, '0')
  return {
    id: `s-${n}`,
    channelId: 'news',
    kind: 'article',
    outlet: REF,
    slug: `story-${n}`,
    permalink: `/news/metro-desk-9/story-${n}`,
    state: 'published',
    headline: `Headline ${n}`,
    dek: `Dek ${n}`,
    kicker: null,
    category: 'Local',
    hero: null,
    publishedScenarioTime: `2026-12-02T${hour}:${minute}:00Z`,
    updatedScenarioTime: null,
    featured: false,
    payload: {},
    ...over,
  }
}

const fake = (homeLead: OutletSkinTokens['layout']['homeLead']): OutletSkinTokens =>
  ({ ...NEUTRAL_SKIN_TOKENS, layout: { rail: true, homeLead } })

const SKINS = [
  { name: 'newsline7 (real)', tokens: NEWSLINE7_TOKENS, key: NEWSLINE7_SKIN_KEY },
  { name: 'courier-ledger (real)', tokens: LEDGER_TOKENS, key: COURIER_LEDGER_SKIN_KEY },
  { name: 'fake list-lead', tokens: fake('list-lead'), key: 'fake-wire' },
  { name: 'fake clutter (tabloid key)', tokens: fake('clutter'), key: TABLOID_SKIN_KEY },
] as const

type Props = Partial<SectionPageProps> & { items: readonly ChannelContentSummaryDto[] }

function renderSection(props: Props, skin: { tokens: OutletSkinTokens; key: string } = SKINS[1]) {
  const wrap = (p: Props) => (
    <StrictMode>
      <MemoryRouter initialEntries={['/news/metro-desk-9/section/Local']}>
        <SkinScope scopeId="outlet-metro-desk-9" tokens={skin.tokens} skinKey={skin.key}>
          <SectionPage outlet={OUTLET} category="Local" {...p} />
        </SkinScope>
      </MemoryRouter>
    </StrictMode>
  )
  const view = render(wrap(props))
  return { ...view, update: (p: Props) => view.rerender(wrap(p)) }
}

function scrollTo(y: number) {
  Object.defineProperty(window, 'scrollY', { configurable: true, value: y })
  fireEvent.scroll(window)
}

const rowHeadlines = () =>
  within(screen.getByTestId('section-list')).getAllByRole('heading', { level: 3 }).map(h => h.textContent)

beforeEach(() => {
  pinScenarioClock('2026-12-02T20:00:00Z')
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  scrollTo(0)
})
afterEach(() => {
  scrollTo(0)
  resetExerciseClock()
  vi.restoreAllMocks()
})

describe('AC Listing', () => {
  it('lists the category\'s published stories newest first, with a section h1 in the outlet\'s words', () => {
    renderSection({
      items: [story(1), story(4, { category: 'Weather' }), story(3), story(2, { state: 'draft' as never })],
    })
    const h1s = screen.getAllByRole('heading', { level: 1 })
    expect(h1s).toHaveLength(1)
    expect(h1s[0]).toHaveTextContent('Local')
    expect(rowHeadlines()).toEqual(['Headline 3', 'Headline 1'])
    // The masthead name is not a heading on a section page.
    expect(screen.queryByRole('heading', { name: 'Metro Desk 9' })).toBeNull()
  })

  it('draws a page of rows, then Load more reveals the next page, then asks for the cursor', async () => {
    const onLoadMore = vi.fn(() => Promise.resolve())
    const items = Array.from({ length: LATEST_PAGE_SIZE + 3 }, (_, i) => story(i + 1))
    renderSection({ items, hasMore: true, onLoadMore })
    expect(rowHeadlines()).toHaveLength(LATEST_PAGE_SIZE)
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(rowHeadlines()).toHaveLength(LATEST_PAGE_SIZE + 3)
    expect(onLoadMore).not.toHaveBeenCalled()
    // Focus lands on the first newly revealed row.
    expect(document.activeElement).toHaveTextContent(`Headline ${3}`)
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(onLoadMore).toHaveBeenCalledTimes(1)
  })

  it('no Load more when everything shows and there is no cursor', () => {
    renderSection({ items: [story(1)] })
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('every row links to its host-relative permalink; no exercise id in any link', () => {
    const { container } = renderSection({ items: [story(1), story(2)] })
    for (const a of container.querySelectorAll('a')) {
      expect(a.getAttribute('href')).toMatch(/^\/news\/metro-desk-9/)
      expect(a.getAttribute('href')).not.toMatch(/ex-1|exercise/i)
    }
  })
})

describe('AC Unknown category / empty', () => {
  it('a known category with no stories shows an in-fiction empty state (still one h1, no list)', () => {
    renderSection({ items: [story(1, { category: 'Weather' })] })
    expect(screen.getByTestId('section-empty')).toHaveTextContent(
      'There are no Local stories on Metro Desk 9 just yet. Check back soon.',
    )
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.queryByTestId('section-list')).toBeNull()
  })

  it('an empty first page with a cursor offers Load more, not "no stories"', () => {
    renderSection({ items: [], hasMore: true, onLoadMore: () => Promise.resolve() })
    expect(screen.queryByTestId('section-empty')).toBeNull()
    expect(screen.getByRole('button', { name: 'Load more' })).toBeInTheDocument()
  })
})

describe('AC Active nav', () => {
  it('marks this section aria-current="page" (and only it); the link set is the configured categories in order', () => {
    renderSection({ items: [story(1)] })
    const nav = screen.getByRole('navigation', { name: 'Metro Desk 9 sections' })
    const links = within(nav).getAllByRole('link')
    expect(links.map(link => link.textContent)).toEqual(['Home', 'Local', 'Weather', 'Public Safety'])
    expect(links.filter(link => link.getAttribute('aria-current') === 'page').map(l => l.textContent))
      .toEqual(['Local'])
    expect(within(nav).getByRole('link', { name: 'Public Safety' }))
      .toHaveAttribute('href', '/news/metro-desk-9/section/Public%20Safety')
  })

  it('the current entry is marked by weight AND underline, never colour alone', () => {
    const css = readSrcFile('features/news/masthead/SectionNav.module.css')
    const start = css.indexOf("[aria-current='page']")
    expect(start).toBeGreaterThan(-1)
    const rule = css.slice(start, css.indexOf('}', start))
    expect(rule).toMatch(/font-weight/)
    expect(rule).toMatch(/text-decoration/)
  })

  it('keyboard at 375px: the Sections disclosure opens, every section link is reachable, Escape returns', async () => {
    const original = window.matchMedia
    window.matchMedia = ((query: string) => ({
      matches: false, // 375px: no min-width query matches
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    try {
      const user = userEvent.setup()
      renderSection({ items: [story(1)] })
      const toggle = screen.getByRole('button', { name: 'Sections' })
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await user.tab() // the masthead's name link
      await user.tab()
      expect(toggle).toHaveFocus()
      await user.keyboard('{Enter}')
      expect(toggle).toHaveAttribute('aria-expanded', 'true')
      const list = document.getElementById(toggle.getAttribute('aria-controls') ?? '')
      expect(list).toHaveAttribute('data-open', 'true')
      const reached: string[] = []
      for (let i = 0; i < 4; i += 1) {
        await user.tab()
        reached.push(document.activeElement?.textContent ?? '')
      }
      expect(reached).toEqual(['Home', 'Local', 'Weather', 'Public Safety'])
      expect(document.activeElement).not.toHaveAttribute('aria-current')
      await user.keyboard('{Escape}')
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      expect(toggle).toHaveFocus()
    } finally {
      window.matchMedia = original
    }
  })

  it('CSS: 44px targets (Load more, N new stories, nav links on a coarse pointer)', () => {
    const page = readSrcFile('features/news/home/OutletHome.module.css')
    expect(page).toMatch(/\.loadMore,\s*\.newStories\s*\{[^}]*min-height: 44px/s)
    const nav = readSrcFile('features/news/masthead/SectionNav.module.css')
    const start = nav.indexOf(".nav[data-coarse='true'] .link {")
    expect(nav.slice(start, nav.indexOf('}', start))).toMatch(/min-height:\s*44px/)
  })
})

describe('AC Live + burst', () => {
  it('scrolled away: pending stories wait behind "N new stories"; the list does not move', async () => {
    const onMergePending = vi.fn()
    const items = [story(1), story(2)]
    const { update, container } = renderSection({ items, onMergePending })
    scrollTo(600)
    const before = container.querySelector('[data-testid="section-main"]')?.innerHTML
    update({ items, onMergePending, pending: [story(10), story(11)] })
    const button = screen.getByTestId('new-stories')
    expect(button).toHaveTextContent('2 new stories')
    expect(container.querySelector('[data-testid="section-main"]')?.innerHTML).toBe(before)
    expect(onMergePending).not.toHaveBeenCalled()
    // The button comes before the story links in tab order.
    const firstStoryLink = screen.getByRole('link', { name: 'Headline 2' })
    const order = button.compareDocumentPosition(firstStoryLink)
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await userEvent.click(button)
    expect(onMergePending).toHaveBeenCalled()
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0 })
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: 'Latest' }))
  })

  it('at scroll top, pending stories merge in place with no control', () => {
    const onMergePending = vi.fn()
    const items = [story(1)]
    const { update } = renderSection({ items, onMergePending })
    update({ items, onMergePending, pending: [story(5)] })
    expect(onMergePending).toHaveBeenCalled()
    expect(screen.queryByTestId('new-stories')).toBeNull()
  })

  it('scrolling back to the top merges what accumulated', () => {
    const onMergePending = vi.fn()
    const items = [story(1)]
    const { update } = renderSection({ items, onMergePending })
    scrollTo(600)
    update({ items, onMergePending, pending: [story(5)] })
    expect(onMergePending).not.toHaveBeenCalled()
    act(() => scrollTo(0))
    expect(onMergePending).toHaveBeenCalled()
  })

  it('announces through one polite live region, at most once per 5 s for a burst', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const items = [story(1)]
      const { update, container } = renderSection({ items })
      scrollTo(600)
      expect(container.querySelectorAll('[aria-live="polite"]')).toHaveLength(1)
      const region = screen.getByTestId('live-region-announcer')
      expect(region).toHaveAttribute('aria-live', 'polite')
      act(() => update({ items, pending: [story(5)] }))
      expect(region.textContent?.trim()).toBe('1 new story')
      act(() => update({ items, pending: [story(5), story(6)] }))
      act(() => update({ items, pending: [story(5), story(6), story(7)] }))
      // Still inside the 5 s window: nothing new was said.
      expect(region.textContent?.trim()).toBe('1 new story')
      act(() => { vi.advanceTimersByTime(5_000) })
      expect(region.textContent?.trim()).toMatch(/^\d+ new stories$/)
      expect(container.querySelectorAll('[aria-live="polite"]')).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a retracted story (gone from items) disappears from the list', () => {
    const { update } = renderSection({ items: [story(1), story(2)] })
    update({ items: [story(2)] })
    expect(rowHeadlines()).toEqual(['Headline 2'])
  })
})

/**
 * The section renders here without the channel shell around it, so some text sits outside a
 * landmark in this harness: `region` is waived here. The helper's defaults also apply: contrast is
 * off (jsdom does not paint) and `aria-hidden-focus` cannot run in jsdom. The rest run, at any
 * impact.
 */
const SECTION_RULES = { region: { enabled: false } }

describe('AC Skin, time, isolation, a11y', () => {
  it.each(SKINS)('$name: one h1, one main, and axe clean (every impact, heading order included)', async skin => {
    const { container } = renderSection({ items: [story(1), story(2)], hasMore: true }, skin)
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getAllByRole('main')).toHaveLength(1)
    expect(await axeViolations(container, { impact: 'any', rules: SECTION_RULES })).toEqual([])
  })

  it.each(SKINS)('$name: the empty state is axe clean too', async skin => {
    const { container } = renderSection({ items: [] }, skin)
    expect(await axeViolations(container, { impact: 'any', rules: SECTION_RULES })).toEqual([])
  })

  it('draws times only through ScenarioDateline (a <time> per row, scenario instant)', () => {
    const { container } = renderSection({ items: [story(61)] })
    const time = container.querySelector('[data-testid="section-list"] time')
    expect(time).not.toBeNull()
    expect(time?.getAttribute('datetime')).toBe('2026-12-02T01:01:00Z')
  })

  it('no clutter, rail or lead on a section page, in any skin (a section is a list)', () => {
    renderSection({ items: [story(1)] }, SKINS[3])
    expect(screen.queryByTestId('clutter-slot')).toBeNull()
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(screen.queryByTestId('lead-story')).toBeNull()
  })

  it('the page reads only skin custom properties: no skin key in its source', () => {
    for (const file of ['section/SectionPage.tsx', 'section/SectionPage.module.css']) {
      const source = readSrcFile(`features/news/${file}`)
      for (const key of [NEWSLINE7_SKIN_KEY, COURIER_LEDGER_SKIN_KEY, TABLOID_SKIN_KEY]) {
        expect(source, file).not.toContain(key)
      }
    }
  })
})

/**
 * Story 15 (#732): the outlet home page. One describe per Acceptance Criterion.
 *
 * PROVISIONAL "four skins" claim: only 2 of the 4 skins are real; the AC is not fully proven until
 * news 12 (National Wire) and 13 (The Scoop) land and these fakes are swapped for them.
 * "All four skins": the two REAL registered skins (Newsline 7: video-lead + rail; Courier-Ledger:
 * text-lead + rail) plus FAKE token files for the other layout enums (list-lead; clutter under
 * the tabloid key and under another key), because National Wire and The Scoop token files are
 * not built yet (news 12, 13). Swap the fakes for the real skins when those land.
 */
import { useState } from 'react'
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
  type ContentMediaDto,
  type OutletDto,
  type OutletSkinTokens,
} from '@/features/channels'
import {
  pinScenarioClock,
  resetExerciseClock,
  seriousAxeViolations,
} from '@/features/channels/primitives/primitivesTestUtils'
import { axeViolations } from '@/test/axe'
import { tokens as NEWSLINE7_TOKENS, NEWSLINE7_SKIN_KEY } from '../skins/newsline7'
import { tokens as LEDGER_TOKENS, COURIER_LEDGER_SKIN_KEY } from '../skins/courier-ledger'
import { LeadStory, OutletHome, StoryRow, type OutletHomeProps } from '.'
import { LATEST_PAGE_SIZE } from './homeModel'

// Counts ScenarioDateline renders per instant: a memoized StoryRow that does not re-render leaves
// its dateline's count unchanged (L-1).
const datelineRenders = vi.hoisted(() => new Map<string, number>())
vi.mock('@/features/channels', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/channels')>()
  const Real = actual.ScenarioDateline
  function CountingDateline(props: React.ComponentProps<typeof Real>) {
    datelineRenders.set(props.scenarioTime, (datelineRenders.get(props.scenarioTime) ?? 0) + 1)
    return <Real {...props} />
  }
  return { ...actual, ScenarioDateline: CountingDateline }
})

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
  categories: ['Local', 'Weather', 'Sports'],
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
    category: null,
    hero: null,
    publishedScenarioTime: `2026-12-02T${hour}:${minute}:00Z`,
    updatedScenarioTime: null,
    featured: false,
    payload: {},
    ...over,
  }
}

const VIDEO: ContentMediaDto = {
  id: 'v-1', kind: 'video', role: 'hero', url: '/media/v.mp4', posterUrl: '/media/v.jpg',
  contentType: 'video/mp4', width: 1280, height: 720, durationSec: 92, alt: 'Flood video', caption: null,
}

function skinTokens(homeLead: OutletSkinTokens['layout']['homeLead'], rail = true): OutletSkinTokens {
  return { ...NEUTRAL_SKIN_TOKENS, layout: { rail, homeLead } }
}

const SKINS = [
  { name: 'newsline7 (real, video-lead)', tokens: NEWSLINE7_TOKENS, key: NEWSLINE7_SKIN_KEY },
  { name: 'courier-ledger (real, text-lead)', tokens: LEDGER_TOKENS, key: COURIER_LEDGER_SKIN_KEY },
  { name: 'fake list-lead', tokens: skinTokens('list-lead'), key: 'fake-wire' },
  { name: 'fake clutter (tabloid key)', tokens: skinTokens('clutter'), key: TABLOID_SKIN_KEY },
] as const

interface TestSkin {
  readonly tokens: OutletSkinTokens
  readonly key: string
}

const NEWSLINE7: TestSkin = { tokens: NEWSLINE7_TOKENS, key: NEWSLINE7_SKIN_KEY }

function home(props: Partial<OutletHomeProps> & { items: readonly ChannelContentSummaryDto[] }) {
  return <OutletHome outlet={OUTLET} {...props} />
}

function renderHome(
  props: Partial<OutletHomeProps> & { items: readonly ChannelContentSummaryDto[] },
  skin: TestSkin = { tokens: LEDGER_TOKENS, key: COURIER_LEDGER_SKIN_KEY },
) {
  const wrap = (p: typeof props) => (
    <MemoryRouter>
      <SkinScope scopeId="outlet-metro-desk-9" tokens={skin.tokens} skinKey={skin.key}>
        {home(p)}
      </SkinScope>
    </MemoryRouter>
  )
  const view = render(wrap(props))
  return { ...view, update: (p: typeof props) => view.rerender(wrap(p)) }
}

beforeEach(() => {
  pinScenarioClock('2026-12-02T20:00:00Z')
})
afterEach(() => {
  resetExerciseClock()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('content set (NWS-003)', () => {
  const items = [
    story(1, { category: 'Local', publishedScenarioTime: '2026-12-02T10:00:00Z' }),
    story(2, { category: 'Local', publishedScenarioTime: '2026-12-02T12:00:00Z' }),
    story(3, { category: 'Weather', publishedScenarioTime: '2026-12-02T11:00:00Z' }),
    story(4, { category: null, publishedScenarioTime: '2026-12-02T09:00:00Z' }),
  ]

  it('shows the lead, one block per category (hidden when empty) and a newest-first Latest list', () => {
    renderHome({ items })
    expect(screen.getByTestId('lead-story')).toHaveTextContent('Headline 2')
    const blocks = screen.getAllByTestId('category-block')
    expect(blocks.map(b => within(b).getByRole('heading', { level: 2 }).textContent)).toEqual(['Local', 'Weather'])
    expect(screen.queryByRole('heading', { name: 'Sports' })).toBeNull()
    const latest = within(screen.getByTestId('latest-section')).getAllByTestId('story-row')
    expect(latest.map(r => within(r).getByRole('link').textContent)).toEqual([
      'Headline 3', 'Headline 1', 'Headline 4',
    ])
  })

  it('caps each category block at four stories', () => {
    const many = Array.from({ length: 9 }, (_, i) => story(i + 1, { category: 'Local' }))
    renderHome({ items: many })
    expect(within(screen.getByTestId('category-block')).getAllByTestId('story-row')).toHaveLength(4)
  })

  it('never renders a draft, scheduled or retracted shape that slips into the list', () => {
    const stray = [
      ...items,
      { ...story(90), state: 'retracted' },
      { ...story(91), state: 'draft' },
      { ...story(92), state: 'scheduled' },
    ] as unknown as ChannelContentSummaryDto[]
    renderHome({ items: stray })
    for (const n of [90, 91, 92]) expect(screen.queryByText(`Headline ${n}`)).toBeNull()
  })

  it('an outlet with no stories shows an in-fiction empty state in its own voice', () => {
    renderHome({ items: [] })
    const empty = screen.getByTestId('home-empty')
    expect(empty).toHaveTextContent('Your city, every hour.')
    expect(empty).toHaveTextContent('There are no stories on Metro Desk 9 just yet')
    expect(screen.queryByTestId('lead-story')).toBeNull()
    expect(screen.queryByTestId('latest-section')).toBeNull()
  })
})

describe('lead selection and XC-002', () => {
  it('the lead is the top-ranked featured story (the featured result is in rank order)', () => {
    const a = story(1, { featured: true, publishedScenarioTime: '2026-12-02T08:00:00Z' })
    const b = story(2, { featured: true, publishedScenarioTime: '2026-12-02T09:00:00Z' })
    const c = story(3, { publishedScenarioTime: '2026-12-02T12:00:00Z' })
    renderHome({ items: [a, b, c], featured: [a, b] })
    expect(screen.getByTestId('lead-story')).toHaveTextContent('Headline 1')
  })

  it('without a featured list, the first featured item in items leads; else the most recent', () => {
    const a = story(1, { featured: true, publishedScenarioTime: '2026-12-02T08:00:00Z' })
    const c = story(3, { publishedScenarioTime: '2026-12-02T12:00:00Z' })
    const { unmount } = renderHome({ items: [a, c] })
    expect(screen.getByTestId('lead-story')).toHaveTextContent('Headline 1')
    unmount()
    renderHome({ items: [story(4, { publishedScenarioTime: '2026-12-02T07:00:00Z' }), c] })
    expect(screen.getByTestId('lead-story')).toHaveTextContent('Headline 3')
  })

  it('a Background item is indistinguishable: no flag, label or attribute is drawn', () => {
    const plain = story(1, { publishedScenarioTime: '2026-12-02T08:00:00Z' })
    const bg = { ...story(2, { publishedScenarioTime: '2026-12-02T09:00:00Z' }), background: true, featuredRank: 3 }
    const withBg = renderHome({ items: [plain, bg as ChannelContentSummaryDto] })
    const stripIds = (html: string) => html.replace(/_r_[0-9a-z]+_/g, 'id')
    const withBgHtml = stripIds(withBg.container.innerHTML)
    withBg.unmount()
    const without = renderHome({ items: [plain, story(2, { publishedScenarioTime: '2026-12-02T09:00:00Z' })] })
    expect(withBgHtml).toBe(stripIds(without.container.innerHTML))
    expect(withBgHtml.toLowerCase()).not.toContain('background')
  })

  it('shows nothing telemetry-derived (no counts, no "most read")', () => {
    renderHome({ items: Array.from({ length: 5 }, (_, i) => story(i + 1)) })
    const text = document.body.textContent?.toLowerCase() ?? ''
    expect(text).not.toMatch(/most read|trending|views|popular/)
  })
})

describe('lead modes (D3-P2)', () => {
  const videoLead = story(1, { featured: true, hero: VIDEO })
  const textLead = story(1, { featured: true, dek: 'The dek.' })
  const rest = [story(2), story(3)]

  it('video-lead: a video thumbnail with a play affordance, never autoplay, never a <video>', () => {
    const { container } = renderHome({ items: [videoLead, ...rest] }, NEWSLINE7)
    expect(screen.getByTestId('outlet-home')).toHaveAttribute('data-lead-mode', 'video-lead')
    const thumb = screen.getByTestId('lead-video-thumb')
    expect(thumb).toHaveAttribute('href', videoLead.permalink)
    expect(thumb.querySelector('svg')).not.toBeNull()
    expect(thumb).toHaveTextContent('1:32')
    expect(container.querySelector('video, audio, [autoplay]')).toBeNull()
    expect(screen.getByRole('link', { name: /Video: Headline 1/ })).toBeInTheDocument()
  })

  it('video-lead falls back to text-lead when the lead has no video hero', () => {
    renderHome({ items: [textLead, ...rest] }, NEWSLINE7)
    expect(screen.getByTestId('outlet-home')).toHaveAttribute('data-lead-mode', 'text-lead')
    expect(screen.queryByTestId('lead-video-thumb')).toBeNull()
    expect(screen.getByText('The dek.')).toBeInTheDocument()
  })

  it('text-lead: headline + dek, no thumbnail', () => {
    renderHome({ items: [textLead, ...rest] })
    expect(screen.getByTestId('outlet-home')).toHaveAttribute('data-lead-mode', 'text-lead')
    expect(within(screen.getByTestId('lead-story')).getByRole('heading', { level: 2 })).toHaveTextContent('Headline 1')
    expect(screen.getByText('The dek.')).toBeInTheDocument()
    expect(screen.queryByTestId('lead-video-thumb')).toBeNull()
  })

  it('list-lead: a headline list with no hero and no lead article', () => {
    renderHome(
      { items: [{ ...videoLead }, ...rest] },
      { tokens: skinTokens('list-lead'), key: 'fake-wire' },
    )
    expect(screen.getByTestId('outlet-home')).toHaveAttribute('data-lead-mode', 'list-lead')
    expect(screen.queryByTestId('lead-story')).toBeNull()
    expect(screen.queryByTestId('lead-video-thumb')).toBeNull()
    const list = within(screen.getByTestId('lead-list'))
    expect(list.getAllByTestId('story-row')).toHaveLength(3)
    expect(list.queryByText('Dek 2')).toBeNull()
  })

  it('clutter is honored for the tabloid key with an injected slot', () => {
    renderHome(
      { items: [textLead, ...rest], clutterSlot: <p>chips</p> },
      { tokens: skinTokens('clutter'), key: TABLOID_SKIN_KEY },
    )
    expect(screen.getByTestId('outlet-home')).toHaveAttribute('data-lead-mode', 'clutter')
    expect(screen.getByTestId('clutter-slot')).toHaveTextContent('chips')
  })

  it('clutter is NOT honored for any other skin key (falls back to text-lead, slot unused)', () => {
    renderHome(
      { items: [textLead, ...rest], clutterSlot: <p>chips</p> },
      { tokens: skinTokens('clutter'), key: 'national-wire' },
    )
    expect(screen.getByTestId('outlet-home')).toHaveAttribute('data-lead-mode', 'text-lead')
    expect(screen.queryByTestId('clutter-slot')).toBeNull()
  })

  it('clutter with the tabloid key but no slot also falls back to text-lead', () => {
    renderHome({ items: [textLead, ...rest] }, { tokens: skinTokens('clutter'), key: TABLOID_SKIN_KEY })
    expect(screen.getByTestId('outlet-home')).toHaveAttribute('data-lead-mode', 'text-lead')
  })
})

describe('rail', () => {
  const items = Array.from({ length: 8 }, (_, i) => story(i + 1))

  it('rail: true renders a rail after the main column (beside >= 1024px, below on mobile)', () => {
    renderHome({ items })
    const page = screen.getByTestId('outlet-home')
    expect(page).toHaveAttribute('data-rail', 'true')
    const rail = screen.getByRole('complementary', { name: 'More headlines' })
    const latest = screen.getByTestId('latest-section')
    // The rail follows the main column in DOM order, which is what folds it below on mobile.
    expect(latest.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(rail).getAllByTestId('story-row').length).toBeLessThanOrEqual(6)
  })

  it('rail: false omits it', () => {
    renderHome({ items }, { tokens: skinTokens('text-lead', false), key: 'fake' })
    expect(screen.getByTestId('outlet-home')).toHaveAttribute('data-rail', 'false')
    expect(screen.queryByTestId('home-rail')).toBeNull()
  })

  it('the rail holds headlines and datelines only: no platform widgets or counts', () => {
    renderHome({ items })
    const rail = screen.getByTestId('home-rail')
    expect(rail.querySelectorAll('button, input, form, iframe')).toHaveLength(0)
    expect(rail.textContent?.toLowerCase()).not.toMatch(/most read|trending|views|share/)
  })
})

describe('breaking on home', () => {
  const lead = { ...story(1, { featured: true }), payload: { breaking: { text: 'Bridge closed' } } }

  it('renders the injected banner above the lead when the lead is breaking', () => {
    renderHome({ items: [lead, story(2)], renderBreaking: () => <p data-testid="banner">BREAKING NEWS</p> })
    const article = screen.getByTestId('lead-story')
    const banner = within(article).getByTestId('banner')
    expect(banner.compareDocumentPosition(within(article).getByRole('heading', { level: 2 })))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('renders nothing when the lead is not breaking, or no banner is injected', () => {
    const { unmount } = renderHome({ items: [story(1), story(2)], renderBreaking: () => <p data-testid="banner" /> })
    expect(screen.queryByTestId('banner')).toBeNull()
    unmount()
    renderHome({ items: [lead, story(2)] })
    expect(screen.queryByText(/breaking/i)).toBeNull()
  })
})

describe('live and burst legibility (NFR-002)', () => {
  function setScroll(y: number) {
    Object.defineProperty(window, 'scrollY', { configurable: true, value: y })
    fireEvent.scroll(window)
  }
  afterEach(() => setScroll(0))

  it('does not jump under a reader: pending shows a "N new stories" button and no merge happens', () => {
    setScroll(600)
    const onMergePending = vi.fn()
    renderHome({ items: [story(1)], pending: [story(2), story(3)], onMergePending })
    expect(screen.getByRole('button', { name: '2 new stories' })).toBeInTheDocument()
    expect(onMergePending).not.toHaveBeenCalled()
    expect(screen.queryByText('Headline 2')).toBeNull()
  })

  it('merges on activation, scrolls to top and focuses the lead heading', async () => {
    setScroll(600)
    const onMergePending = vi.fn()
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    renderHome({ items: [story(1)], pending: [story(2)], onMergePending })
    await userEvent.click(screen.getByRole('button', { name: '1 new story' }))
    expect(onMergePending).toHaveBeenCalledTimes(1)
    // M-4: scrolled to the top, focus on the named lead heading (a focus target, not <main>).
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 })
    const heading = within(screen.getByTestId('lead-story')).getByRole('heading', { level: 2 })
    expect(heading).toHaveFocus()
    expect(heading).toHaveAttribute('tabindex', '-1')
    expect(readSrcFile('features/news/home/LeadStory.module.css')).toMatch(/\.headline:focus\s*\{[^}]*outline/)
  })

  it('at scroll top, pending stories merge in place with no control', () => {
    setScroll(0)
    const onMergePending = vi.fn()
    renderHome({ items: [story(1)], pending: [story(2)], onMergePending })
    expect(onMergePending).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('new-stories')).toBeNull()
  })

  it('scrolling back to the top merges what accumulated', () => {
    setScroll(600)
    const onMergePending = vi.fn()
    renderHome({ items: [story(1)], pending: [story(2)], onMergePending })
    expect(onMergePending).not.toHaveBeenCalled()
    act(() => setScroll(0))
    expect(onMergePending).toHaveBeenCalledTimes(1)
  })

  it('announces through one polite live region, at most once per 5 s for a burst', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    setScroll(600)
    const view = renderHome({ items: [story(1)], pending: [] })
    const region = screen.getByTestId('live-region-announcer')
    expect(region).toHaveAttribute('aria-live', 'polite')
    const burst = (n: number) => Array.from({ length: n }, (_, i) => story(100 + i))
    act(() => view.update({ items: [story(1)], pending: burst(1) }))
    expect(region.textContent?.trim()).toBe('1 new story')
    act(() => view.update({ items: [story(1)], pending: burst(10) }))
    act(() => view.update({ items: [story(1)], pending: burst(30) }))
    // Still inside the window: nothing new was said.
    expect(region.textContent?.trim()).toBe('1 new story')
    act(() => { vi.advanceTimersByTime(5_000) })
    expect(region.textContent?.trim()).toBe('29 new stories')
  })

  it('a retracted story disappears from every block (lead, category, latest and rail)', () => {
    const a = story(1, { category: 'Local', featured: true, publishedScenarioTime: '2026-12-02T12:00:00Z' })
    const b = story(2, { category: 'Local', publishedScenarioTime: '2026-12-02T11:00:00Z' })
    const c = story(3, { category: 'Local', publishedScenarioTime: '2026-12-02T10:00:00Z' })
    const view = renderHome({ items: [a, b, c] })
    expect(screen.getAllByText('Headline 2').length).toBeGreaterThanOrEqual(2)
    view.update({ items: [a, c] })
    expect(screen.queryByText('Headline 2')).toBeNull()
    view.update({ items: [b, c] })
    expect(screen.queryByText('Headline 1')).toBeNull()
    expect(within(screen.getByTestId('lead-story')).getByText('Headline 2')).toBeInTheDocument()
  })

  it('perf: a burst of 30 publishes keeps the rendered rows bounded and is fast', () => {
    setScroll(600)
    const base = Array.from({ length: 60 }, (_, i) => story(i + 1, { category: i % 2 ? 'Local' : 'Weather' }))
    const view = renderHome({ items: base })
    const rowsBefore = screen.getAllByTestId('story-row').length
    const started = performance.now()
    const burst: ChannelContentSummaryDto[] = []
    for (let i = 0; i < 30; i++) {
      burst.push(story(200 + i, { category: 'Local' }))
      view.update({ items: base, pending: [...burst] })
    }
    // The page never moved under the reader while the burst arrived; then one merge.
    expect(screen.getByRole('button', { name: '30 new stories' })).toBeInTheDocument()
    view.update({ items: [...burst, ...base], pending: [] })
    const elapsed = performance.now() - started
    const latest = within(screen.getByTestId('latest-section')).getAllByTestId('story-row')
    expect(latest).toHaveLength(LATEST_PAGE_SIZE)
    expect(screen.getAllByTestId('story-row').length).toBeLessThanOrEqual(rowsBefore + 6)
    expect(elapsed).toBeLessThan(3_000)
  })

  it('Load more reveals the next page of rows in hand, then asks the container for the cursor', async () => {
    setScroll(600)
    const onLoadMore = vi.fn()
    const items = Array.from({ length: LATEST_PAGE_SIZE + 6 }, (_, i) => story(i + 1))
    renderHome({ items, hasMore: true, onLoadMore })
    const latest = () => within(screen.getByTestId('latest-section')).getAllByTestId('story-row')
    expect(latest()).toHaveLength(LATEST_PAGE_SIZE)
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(latest()).toHaveLength(LATEST_PAGE_SIZE + 5)
    expect(onLoadMore).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(onLoadMore).toHaveBeenCalledTimes(1)
  })

  it('H-1: rows the container appends after Load more show at once, with no second click', async () => {
    setScroll(600)
    const onLoadMore = vi.fn()
    const items = Array.from({ length: LATEST_PAGE_SIZE + 1 }, (_, i) => story(i + 1))
    const view = renderHome({ items, hasMore: true, onLoadMore })
    const latest = () => within(screen.getByTestId('latest-section')).getAllByTestId('story-row')
    expect(latest()).toHaveLength(LATEST_PAGE_SIZE)
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(onLoadMore).toHaveBeenCalledTimes(1)
    const older = Array.from({ length: 8 }, (_, i) =>
      story(100 + i, { publishedScenarioTime: `2026-12-01T0${i}:00:00Z` }))
    view.update({ items: [...items, ...older], hasMore: false, onLoadMore })
    expect(latest()).toHaveLength(LATEST_PAGE_SIZE + 8)
  })

  it('no Load more when everything is showing and there is no cursor', () => {
    renderHome({ items: [story(1), story(2)] })
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })
})

describe('scenario time, isolation and a11y', () => {
  it('draws times only through ScenarioDateline, in the exercise zone (COR-053)', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2031-01-01T00:00:00Z'))
    const items = [story(1, { publishedScenarioTime: '2026-12-02T18:32:00Z' }), story(2)]
    renderHome({ items })
    const datelines = screen.getAllByTestId('scenario-dateline')
    expect(datelines.length).toBeGreaterThanOrEqual(items.length)
    expect(screen.getAllByText(/1:32 PM/).length).toBeGreaterThan(0)
    expect(document.body.textContent).not.toContain('2031')
    // Every <time> on the page lives inside a dateline.
    for (const t of Array.from(document.querySelectorAll('time'))) {
      expect(t.closest('[data-testid="scenario-dateline"]')).not.toBeNull()
    }
  })

  it('the home never builds an exercise id into a link and fetches nothing', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'))
    const { container } = renderHome({ items: [story(1), story(2)] })
    for (const a of Array.from(container.querySelectorAll('a'))) {
      expect(a.getAttribute('href')).toMatch(/^\/news\/metro-desk-9/)
      expect(a.getAttribute('href')).not.toMatch(/ex-1|exercise/i)
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it.each(SKINS)('$name: one h1 (the outlet name), a main landmark, and axe clean', async ({ tokens, key }) => {
    const items = [
      story(1, { featured: true, hero: VIDEO, category: 'Local' }),
      story(2, { category: 'Weather' }),
      story(3),
    ]
    const { container } = renderHome({ items, clutterSlot: <p>chips</p> }, { tokens, key })
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Metro Desk 9')
    expect(screen.getAllByRole('main')).toHaveLength(1)
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('the empty state is also axe clean with one h1', async () => {
    const { container } = renderHome({ items: [] })
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})

describe('de-duplication contract (M-1)', () => {
  const t = (h: number) => `2026-12-02T${String(h).padStart(2, '0')}:00:00Z`
  // Newest first: 20 lead(Local), 19..14 Local x6, 13..10 uncategorised.
  const items = [
    story(20, { category: 'Local', publishedScenarioTime: t(20) }),
    ...[19, 18, 17, 16, 15, 14].map(n => story(n, { category: 'Local', publishedScenarioTime: t(n) })),
    ...[13, 12, 11, 10].map(n => story(n, { publishedScenarioTime: t(n) })),
  ]
  const count = (name: string) => screen.queryAllByText(name).length
  const railNames = () =>
    within(screen.getByTestId('home-rail')).getAllByTestId('story-row').map(r => r.textContent ?? '')

  it('lead is excluded everywhere else; Latest is everything else; rail holds only unblocked stories', () => {
    renderHome({ items })
    expect(count('Headline 20')).toBe(1)
    // Local block shows 19..16 (cap 4); Latest also lists 19..; the rail has 15..10 only.
    const block = within(screen.getByTestId('category-block')).getAllByTestId('story-row')
    expect(block.map(r => r.textContent)).toEqual(
      ['19', '18', '17', '16'].map(n => expect.stringContaining(`Headline ${n}`)),
    )
    const latest = within(screen.getByTestId('latest-section')).getAllByTestId('story-row')
    expect(latest[0]?.textContent).toContain('Headline 19')
    expect(railNames().map(x => /Headline (\d+)/.exec(x)?.[1])).toEqual(
      ['15', '14', '13', '12', '11', '10'],
    )
    // Never more than twice (block + Latest, or Latest + rail).
    for (let n = 10; n <= 20; n++) expect(count(`Headline ${n}`)).toBeLessThanOrEqual(2)
    expect(count('Headline 19')).toBe(2)
  })

  it('the rail is omitted when every story is in a block or the lead', () => {
    renderHome({ items: items.slice(0, 5) })
    expect(screen.queryByTestId('home-rail')).toBeNull()
    expect(screen.getByTestId('outlet-home')).toHaveAttribute('data-rail', 'false')
  })

  it('list-lead: the whole headline list is excluded from blocks, Latest and the rail', () => {
    renderHome({ items }, { tokens: skinTokens('list-lead'), key: 'fake-wire' })
    const top = within(screen.getByTestId('lead-list')).getAllByTestId('story-row')
    expect(top).toHaveLength(6) // 20..15
    for (const n of [20, 19, 18, 17, 16, 15]) expect(count(`Headline ${n}`)).toBe(1)
    expect(within(screen.getByTestId('category-block')).getAllByTestId('story-row')
      .map(r => r.textContent)).toEqual([expect.stringContaining('Headline 14')])
  })

  it('L-5: duplicate category names render one block', () => {
    renderHome({
      items: [story(1, { category: 'Local' }), story(2, { category: 'Local' })],
      outlet: { ...OUTLET, categories: ['Local', 'Local', 'Weather'] },
    })
    expect(screen.getAllByTestId('category-block')).toHaveLength(1)
  })
})

describe('breaking on list-lead (M-2)', () => {
  it('renders the injected banner above the Top stories list for a breaking lead', () => {
    const lead = { ...story(1, { featured: true }), payload: { breaking: { text: 'Bridge closed' } } }
    renderHome(
      { items: [lead, story(2)], renderBreaking: () => <p data-testid="banner">BREAKING</p> },
      { tokens: skinTokens('list-lead'), key: 'fake-wire' },
    )
    const banner = screen.getByTestId('banner')
    const heading = screen.getByRole('heading', { name: 'Top stories' })
    expect(banner.compareDocumentPosition(heading)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('renders nothing when the list-lead lead is not breaking', () => {
    renderHome(
      { items: [story(1), story(2)], renderBreaking: () => <p data-testid="banner" /> },
      { tokens: skinTokens('list-lead'), key: 'fake-wire' },
    )
    expect(screen.queryByTestId('banner')).toBeNull()
  })
})

describe('keyboard order, landmarks and CSS floors (M-5, M-6)', () => {
  afterEach(() => {
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 })
  })

  it('the "N new stories" button comes before the story links in tab order', () => {
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 600 })
    fireEvent.scroll(window)
    renderHome({ items: [story(1), story(2)], pending: [story(3)] })
    const button = screen.getByTestId('new-stories')
    const firstStory = document.querySelector('a[href^="/news/metro-desk-9/story-"]')
    expect(firstStory).not.toBeNull()
    expect(button.compareDocumentPosition(firstStory as Element) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy()
  })

  it('the rail aside is a sibling of main, after it, never inside it', () => {
    renderHome({ items: Array.from({ length: 9 }, (_, i) => story(i + 1)) })
    const main = screen.getByRole('main')
    const aside = screen.getByRole('complementary')
    expect(main.contains(aside)).toBe(false)
    expect(aside.parentElement).toBe(main.parentElement)
    expect(main.compareDocumentPosition(aside) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it.each(SKINS)('$name: landmark and heading-order rules pass at ANY impact', async ({ tokens, key }) => {
    const items = Array.from({ length: 9 }, (_, i) =>
      story(i + 1, { category: i % 2 ? 'Local' : null, hero: i === 8 ? VIDEO : null, featured: i === 8 }))
    const { container } = renderHome({ items, clutterSlot: <p>chips</p> }, { tokens, key })
    expect(await axeViolations(container, {
      impact: 'any',
      runOnly: {
        type: 'rule',
        values: [
          'landmark-complementary-is-top-level',
          'landmark-one-main',
          'landmark-no-duplicate-main',
          'landmark-unique',
          'heading-order',
          'page-has-heading-one',
          // A rule list replaces the helper's rule settings, so Label in Name is named here.
          'label-content-name-mismatch',
        ],
      },
    })).toEqual([])
  })

  it('CSS: 44px coarse-pointer targets and the 1024px / 340px rail breakpoint', () => {
    for (const file of ['StoryRow', 'LeadStory', 'CategoryBlock']) {
      const css = readSrcFile(`features/news/home/${file}.module.css`)
      expect(css, file).toMatch(/@media \(pointer: coarse\)[^}]*\{[^}]*min-height: 44px/s)
    }
    const page = readSrcFile('features/news/home/OutletHome.module.css')
    expect(page).toMatch(/\.loadMore,\s*\.newStories\s*\{[^}]*min-height: 44px/s)
    const breakpoint = /@media \(min-width: 1024px\)[^}]*\{[^}]*grid-template-columns:[^;]*340px/s
    expect(page).toMatch(breakpoint)
  })
})

describe('memoized rows (L-1)', () => {
  it('prepending a story does not re-render the rows that were already there', () => {
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 600 })
    fireEvent.scroll(window)
    const old = Array.from({ length: 6 }, (_, i) => story(i + 1))
    const view = renderHome({ items: old })
    const before = new Map(datelineRenders)
    view.update({ items: [story(30), ...old] })
    // Stories 1..4 are plain rows in both before and after: untouched.
    for (const n of [1, 2, 3, 4]) {
      const at = old[n - 1]?.publishedScenarioTime ?? ''
      expect(datelineRenders.get(at), `story ${n}`).toBe(before.get(at))
    }
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 })
  })
})

describe('permalink safety (L-3)', () => {
  it.each(['https://evil.example/x', '//evil.example/x', '/x://evil.example', '/\\evil.example', 'javascript:alert(1)', 'story-1'])(
    'the home drops a story whose permalink is "%s"',
    permalink => {
      renderHome({ items: [story(1), story(2, { permalink })] })
      expect(screen.queryByText('Headline 2')).toBeNull()
      expect(screen.getAllByText('Headline 1').length).toBeGreaterThan(0)
    },
  )

  it('StoryRow and LeadStory draw an unsafe permalink as plain text, never a link', () => {
    const bad = story(5, { permalink: '//evil.example/x', featured: true })
    render(
      <MemoryRouter>
        <SkinScope scopeId="s" tokens={LEDGER_TOKENS} skinKey={COURIER_LEDGER_SKIN_KEY}>
          <StoryRow item={bad} />
          <LeadStory item={bad} />
        </SkinScope>
      </MemoryRouter>,
    )
    expect(screen.queryAllByRole('link')).toHaveLength(0)
    expect(screen.getAllByText('Headline 5')).toHaveLength(2)
  })
})

describe('review follow-ups', () => {
  function setScroll(y: number) {
    Object.defineProperty(window, 'scrollY', { configurable: true, value: y })
    fireEvent.scroll(window)
  }
  afterEach(() => setScroll(0))

  it('at scroll top, a merge plus a new arrival in one batch (same pending length) still merges', () => {
    setScroll(0)
    const a = story(2)
    const b = story(3)
    interface Batch {
      items: ChannelContentSummaryDto[]
      pending: ChannelContentSummaryDto[]
    }
    function Harness() {
      const [state, setState] = useState<Batch>({
        items: [story(1)],
        pending: [a],
      })
      return (
        <OutletHome
          outlet={OUTLET}
          items={state.items}
          pending={state.pending}
          onMergePending={() => setState(cur => ({
            items: [...cur.items, ...cur.pending],
            // b arrives in the same batch: pending is replaced by an array of the SAME length.
            pending: cur.pending.includes(a) ? [b] : [],
          }))}
        />
      )
    }
    render(
      <MemoryRouter>
        <SkinScope scopeId="s" tokens={LEDGER_TOKENS} skinKey={COURIER_LEDGER_SKIN_KEY}>
          <Harness />
        </SkinScope>
      </MemoryRouter>,
    )
    expect(screen.getAllByText('Headline 2').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Headline 3').length).toBeGreaterThan(0)
    expect(screen.queryByTestId('new-stories')).toBeNull()
  })

  it('a reused component resets the Load more page count when the outlet changes', async () => {
    setScroll(600)
    const items = Array.from({ length: LATEST_PAGE_SIZE + 8 }, (_, i) => story(i + 1))
    const wrap = (slug: string) => (
      <MemoryRouter>
        <SkinScope scopeId="s" tokens={LEDGER_TOKENS} skinKey={COURIER_LEDGER_SKIN_KEY}>
          <OutletHome outlet={{ ...OUTLET, slug }} items={items} />
        </SkinScope>
      </MemoryRouter>
    )
    const view = render(wrap('metro-desk-9'))
    const latest = () => within(screen.getByTestId('latest-section')).getAllByTestId('story-row')
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(latest()).toHaveLength(LATEST_PAGE_SIZE + 7)
    view.rerender(wrap('harbor-gazette'))
    expect(latest()).toHaveLength(LATEST_PAGE_SIZE)
  })

  it('Load more moves focus to the first newly revealed row, even when the button unmounts', async () => {
    setScroll(600)
    const items = Array.from({ length: LATEST_PAGE_SIZE + 6 }, (_, i) => story(i + 1))
    renderHome({ items, hasMore: false })
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
    // Lead is story 18; Latest is 17..1; the 13th row (index 12) is story 5.
    const link = within(screen.getByTestId('latest-section')).getByRole('link', { name: 'Headline 5' })
    expect(link).toHaveFocus()
  })

  it('two quick clicks request one fetch until the items change', () => {
    setScroll(600)
    const onLoadMore = vi.fn()
    const items = Array.from({ length: LATEST_PAGE_SIZE }, (_, i) => story(i + 1))
    const view = renderHome({ items, hasMore: true, onLoadMore })
    const button = screen.getByRole('button', { name: 'Load more' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(onLoadMore).toHaveBeenCalledTimes(1)
    view.update({
      items: [...items, story(50, { publishedScenarioTime: '2026-12-01T01:00:00Z' })],
      hasMore: true,
      onLoadMore,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(onLoadMore).toHaveBeenCalledTimes(2)
  })

  it('a string "false" in payload.breaking is not breaking', () => {
    const lead = { ...story(1, { featured: true }), payload: { breaking: 'false' } }
    renderHome({ items: [lead, story(2)], renderBreaking: () => <p data-testid="banner" /> })
    expect(screen.queryByTestId('banner')).toBeNull()
  })

  it('a retracted LEAD (featured list still names it) hands the lead to the next story', () => {
    const a = story(1, { featured: true, publishedScenarioTime: '2026-12-02T12:00:00Z' })
    const b = story(2, { featured: true, publishedScenarioTime: '2026-12-02T11:00:00Z' })
    const c = story(3, { publishedScenarioTime: '2026-12-02T10:00:00Z' })
    const view = renderHome({ items: [a, b, c], featured: [a, b] })
    expect(screen.getByTestId('lead-story')).toHaveTextContent('Headline 1')
    view.update({ items: [b, c], featured: [a, b] })
    expect(screen.queryByText('Headline 1')).toBeNull()
    expect(screen.getByTestId('lead-story')).toHaveTextContent('Headline 2')
  })

  it('Latest shrinking below the revealed count drops the rows and the Load more button', async () => {
    setScroll(600)
    const items = Array.from({ length: LATEST_PAGE_SIZE + 8 }, (_, i) => story(i + 1))
    const view = renderHome({ items })
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    const latest = () => within(screen.getByTestId('latest-section')).getAllByTestId('story-row')
    expect(latest()).toHaveLength(LATEST_PAGE_SIZE + 7)
    view.update({ items: items.slice(0, 5) })
    expect(latest()).toHaveLength(4)
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })
})

describe('Load more focus intent and guard (final round)', () => {
  function setScroll(y: number) {
    Object.defineProperty(window, 'scrollY', { configurable: true, value: y })
    fireEvent.scroll(window)
  }
  afterEach(() => setScroll(0))
  const base = Array.from({ length: LATEST_PAGE_SIZE + 1 }, (_, i) => story(i + 1))
  const older = (n: number, from = 100) => Array.from({ length: n }, (_, i) =>
    story(from + i, { publishedScenarioTime: `2026-12-01T0${i}:00:00Z` }))
  const rows = () => within(screen.getByTestId('latest-section')).getAllByTestId('story-row')
  const onRowLink = () => document.activeElement?.closest('[data-testid="story-row"]') !== null

  it('a fetch that settles with no growth, then a live merge: no focus jump, no extra rows', () => {
    setScroll(600)
    const onLoadMore = vi.fn()
    const view = renderHome({ items: base, hasMore: true, onLoadMore })
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    view.update({ items: base, hasMore: true, onLoadMore, loadingMore: true })
    view.update({ items: base, hasMore: true, onLoadMore, loadingMore: false })
    view.update({ items: [...base, ...older(3)], hasMore: true, onLoadMore })
    expect(onRowLink()).toBe(false)
    expect(rows()).toHaveLength(LATEST_PAGE_SIZE)
  })

  it('a slug change with an armed intent: focus does not move when rows arrive', () => {
    setScroll(600)
    const onLoadMore = vi.fn()
    const view = renderHome({ items: base, hasMore: true, onLoadMore })
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    view.update({
      outlet: { ...OUTLET, slug: 'harbor-gazette' },
      items: [...base, ...older(3)],
      hasMore: true,
      onLoadMore,
    })
    expect(onRowLink()).toBe(false)
  })

  it('a live merge while the intent is armed does not take the focus', () => {
    setScroll(600)
    const onLoadMore = vi.fn()
    const onMergePending = vi.fn()
    const view = renderHome({ items: base, hasMore: true, onLoadMore, pending: [], onMergePending })
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    view.update({ items: base, pending: [story(90)], hasMore: true, onLoadMore, onMergePending })
    fireEvent.click(screen.getByTestId('new-stories'))
    view.update({
      items: [story(90), ...base],
      pending: [],
      hasMore: true,
      onLoadMore,
      onMergePending,
    })
    expect(rows()).toHaveLength(LATEST_PAGE_SIZE)
  })

  it('the async container reveal (rows arrive a render later) focuses the first new row', () => {
    setScroll(600)
    const onLoadMore = vi.fn()
    const view = renderHome({ items: base, hasMore: true, onLoadMore })
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(rows()).toHaveLength(LATEST_PAGE_SIZE)
    view.update({ items: [...base, ...older(5)], hasMore: false, onLoadMore })
    expect(rows()).toHaveLength(LATEST_PAGE_SIZE + 5)
    expect(screen.getByRole('link', { name: 'Headline 104' })).toHaveFocus()
  })

  it('a rejected onLoadMore releases the guard so the next click requests again', async () => {
    setScroll(600)
    const onLoadMore = vi.fn().mockRejectedValue(new Error('network'))
    renderHome({ items: base, hasMore: true, onLoadMore })
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await act(async () => { await Promise.resolve() })
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(onLoadMore).toHaveBeenCalledTimes(2)
  })
})

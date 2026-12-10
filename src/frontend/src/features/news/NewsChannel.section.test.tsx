/**
 * Story 16 (#733): the section pages through the REAL mount, hooks, guards and containers (only
 * the axios transport is faked: `newsMountTestUtils.tsx`), rendered under <StrictMode> as the app
 * is. Navigation, title and focus; one indistinguishable not-found; live arrivals and a
 * 120-per-minute burst; exercise isolation.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChannelNotFound, type ChannelContentSummaryDto, type OutletDto } from '@/features/channels'
import { deferred, retractedFrame } from '@/features/channels/data/dataTestUtils'
import { installScenarioClock } from './article/articleTestSetup'
import {
  Go,
  NEWSLINE,
  articleFor,
  installWorld,
  newStream,
  renderNews,
  summaryOf,
  world,
  type World,
} from './newsMountTestUtils'

const exercise = vi.hoisted(() => ({ id: 'ex-1' }))
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: exercise.id, timeZone: 'America/New_York' }),
}))

installScenarioClock()

/** Newsline 7 with a third, two-word section. */
const OUTLET: OutletDto = { ...NEWSLINE, categories: ['Local', 'Weather', 'Public Safety'] }

const A = articleFor(OUTLET, 'story-a', { category: 'Local', headline: 'Local A' })
const B = articleFor(OUTLET, 'story-b', {
  category: 'Local', headline: 'Local B', publishedScenarioTime: '2026-12-02T15:00:00Z',
})
const W = articleFor(OUTLET, 'story-w', { category: 'Weather', headline: 'Weather W' })
const P = articleFor(OUTLET, 'story-p', { category: 'Public Safety', headline: 'Safety P' })
/** In the content, but not a configured section. */
const S = articleFor(OUTLET, 'story-s', { category: 'Sports', headline: 'Sports S' })

const ROWS: readonly ChannelContentSummaryDto[] = [A, B, W, P, S].map(item => summaryOf(item))
const quiet = { useViewTelemetry: () => undefined }

function sectionWorld(over: Partial<World> = {}): World {
  return world({
    outlets: [OUTLET],
    lists: { 'newsline-7': ROWS },
    items: { 'newsline-7/story-a': A, 'newsline-7/story-b': B },
    ...over,
  })
}

function scrollTo(y: number) {
  Object.defineProperty(window, 'scrollY', { configurable: true, value: y })
  fireEvent.scroll(window)
}

function fresh(n: number, category = 'Local') {
  // Distinct, increasing times (n minutes after 16:00, newer than the fixtures): a total order.
  const minutes = String(n % 60).padStart(2, '0')
  const hour = String(16 + Math.floor(n / 60)).padStart(2, '0')
  return articleFor(OUTLET, `fresh-${n}`, {
    headline: `Fresh ${n}`,
    category,
    publishedScenarioTime: `2026-12-02T${hour}:${minutes}:00Z`,
  })
}

type Stream = ReturnType<typeof newStream>
function publish(stream: Stream, ...items: ReturnType<typeof fresh>[]) {
  act(() => {
    for (const item of items) stream.connection.emit('ContentPublished', summaryOf(item))
    stream.frames.tick()
  })
}

function Back() {
  const navigate = useNavigate()
  return <button type="button" onClick={() => void navigate(-1)}>back</button>
}

const nav = () => screen.getByRole('navigation', { name: 'Newsline 7 sections' })
const currentEntry = () =>
  within(nav()).getAllByRole('link').filter(link => link.getAttribute('aria-current') === 'page')
    .map(link => link.textContent)

async function expectPage(h1Name: string, title: string) {
  const h1 = await screen.findByRole('heading', { level: 1, name: h1Name })
  await waitFor(() => expect(document.title).toBe(title))
  await waitFor(() => expect(document.activeElement).toBe(h1))
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
}

beforeEach(() => {
  exercise.id = 'ex-1'
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  scrollTo(0)
})
afterEach(() => {
  scrollTo(0)
  vi.restoreAllMocks()
})

describe('AC Listing, through the real route', () => {
  it('lists only the section\'s stories newest first under the outlet\'s skin, with a found title', async () => {
    installWorld(sectionWorld())
    const { container } = renderNews('/news/newsline-7/section/Local', { options: quiet, strict: true })
    await expectPage('Local', 'Local | Newsline 7')
    const list = screen.getByTestId('section-list')
    const headlines = within(list).getAllByRole('heading', { level: 3 }).map(h => h.textContent)
    expect(headlines).toEqual(['Local B', 'Local A']) // newest first, this section only
    expect(screen.queryByText('Weather W')).toBeNull()
    expect(container.querySelector('[data-skin-scope]')).not.toBeNull()
    expect(currentEntry()).toEqual(['Local'])
  })

  it('asks the server for the outlet\'s own spelling; no exercise id in any request', async () => {
    const calls = installWorld(sectionWorld())
    renderNews('/news/newsline-7/section/public%20safety', { options: quiet, strict: true })
    await expectPage('Public Safety', 'Public Safety | Newsline 7')
    expect(currentEntry()).toEqual(['Public Safety'])
    expect(screen.getByRole('link', { name: 'Safety P' })).toBeInTheDocument()
    const listCalls = calls.filter(call => call.url === '/channels/news/content')
    expect(listCalls.at(-1)?.params).toEqual({ outlet: 'newsline-7', category: 'Public Safety' })
    for (const call of calls) expect(JSON.stringify(call)).not.toMatch(/ex-1/)
  })

  it('URL case differs and the list lands before the outlets, reader scrolled: rows shown, none "new"', async () => {
    // The first read is keyed on the URL spelling, the second on the outlet's; the arrivals
    // baseline must come from the second, or its rows would be held as live arrivals.
    const outletsGate = deferred<void>()
    const calls = installWorld(sectionWorld({ outletsGate: outletsGate.promise }))
    renderNews('/news/newsline-7/section/public%20safety', {
      options: newStream().options,
      strict: true,
    })
    await waitFor(() => expect(calls.some(call => call.url === '/channels/news/content')).toBe(true))
    // Let the URL-spelling read settle (it is `ready`) while the outlets are still held.
    for (let i = 0; i < 5; i += 1) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    }
    expect(screen.getByTestId('news-loading')).toBeInTheDocument()
    scrollTo(600)
    await act(async () => { outletsGate.resolve() })
    expect(await screen.findByRole('link', { name: 'Safety P' })).toBeInTheDocument()
    const categories = calls.filter(call => call.url === '/channels/news/content')
      .map(call => (call.params as { category?: string }).category)
    expect(categories).toContain('public safety')
    expect(categories).toContain('Public Safety')
    expect(screen.queryByTestId('new-stories')).toBeNull()
    expect(screen.queryByTestId('section-empty')).toBeNull()
  })

  it('a configured section with no stories is a found page with an in-fiction empty state', async () => {
    installWorld(sectionWorld({ lists: { 'newsline-7': [summaryOf(A)] } }))
    renderNews('/news/newsline-7/section/Weather', { options: quiet, strict: true })
    await expectPage('Weather', 'Weather | Newsline 7')
    expect(screen.getByTestId('section-empty'))
      .toHaveTextContent('There are no Weather stories on Newsline 7 just yet. Check back soon.')
    expect(currentEntry()).toEqual(['Weather'])
  })

  it('Load more follows the cursor; the older page\'s rows are shown, never counted as arrivals', async () => {
    const older = summaryOf(articleFor(OUTLET, 'older-1', {
      headline: 'Older local', category: 'Local', publishedScenarioTime: '2026-12-01T09:00:00Z',
    }))
    const olderWeather = summaryOf(articleFor(OUTLET, 'older-2', {
      headline: 'Older weather', category: 'Weather', publishedScenarioTime: '2026-12-01T08:00:00Z',
    }))
    installWorld(sectionWorld({ olderRows: { 'newsline-7': [older, olderWeather] } }))
    renderNews('/news/newsline-7/section/Local', { options: newStream().options, strict: true })
    await screen.findByRole('heading', { level: 1, name: 'Local' })
    scrollTo(600)
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(await screen.findByRole('link', { name: 'Older local' })).toBeInTheDocument()
    expect(screen.queryByText('Older weather')).toBeNull()
    expect(screen.queryByTestId('new-stories')).toBeNull()
  })

  it('a stories failure keeps the outlet masthead with the section still marked, and a retry', async () => {
    installWorld(sectionWorld({ lists: { 'newsline-7': 'error' } }))
    renderNews('/news/newsline-7/section/Local', { options: quiet, strict: true })
    await screen.findByTestId('outlet-error')
    expect(currentEntry()).toEqual(['Local'])
    expect(document.title).toBe('Newsline 7')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})

describe('AC Unknown category: one indistinguishable not-found (DOM, title, focus)', () => {
  function reference(): string {
    const { container, unmount } = render(<MemoryRouter><ChannelNotFound /></MemoryRouter>)
    const html = (container.querySelector('[data-testid="channel-not-found"]') as HTMLElement).outerHTML
    unmount()
    return normalize(html)
  }
  const normalize = (html: string) => html.replace(' tabindex="-1"', '')

  const cases: [string, string, Partial<World>][] = [
    ['unknown section', '/news/newsline-7/section/Business', {}],
    ['a category seen in content but not configured', '/news/newsline-7/section/Sports', {}],
    ['a blank section segment', '/news/newsline-7/section/%20', {}],
    ['a prefix of a real section', '/news/newsline-7/section/Loc', {}],
    ['unknown outlet, real section name', '/news/nope/section/Local', {}],
    ['news disabled (outlets 404)', '/news/newsline-7/section/Local', { outlets: 'not-found' }],
    ['the content list 404s', '/news/newsline-7/section/Local', { lists: {} }],
    ['unknown outlet article (the reference not-found)', '/news/nope/story-a', {}],
  ]

  it.each(cases)('%s: the same not-found, title and focus, outside any outlet scope', async (_n, path, over) => {
    installWorld(sectionWorld(over))
    // Arrive from a found section page, or (when the world itself 404s) from another not-found
    // path, so the pathname always changes and focus placement is exercised.
    const healthy = over.outlets === undefined && over.lists === undefined
    const { container } = renderNews(healthy ? '/news/newsline-7/section/Local' : '/news/nope', {
      options: quiet,
      strict: true,
      shell: <Go to={path} label="go" />,
    })
    if (healthy) await screen.findByRole('heading', { level: 1, name: 'Local' })
    else await screen.findByTestId('channel-not-found')
    const go = screen.getByRole('button', { name: 'go' })
    go.focus()
    await userEvent.click(go)
    const found = await screen.findByTestId('channel-not-found')
    expect(normalize(found.outerHTML)).toBe(reference())
    expect(found.closest('[data-skin-scope]')).toBeNull()
    expect(container.querySelector('[data-skin-scope]')).toBeNull()
    expect(container.querySelectorAll('h1')).toHaveLength(1)
    await waitFor(() => expect(document.title).toBe('Page not found'))
    const h1 = found.querySelector('h1') as HTMLElement
    await waitFor(() => expect(document.activeElement).toBe(h1))
  })

  it('an unknown section in a known outlet never shows the outlet skin while it resolves', async () => {
    let seen = false
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-skin-scope]') !== null) seen = true
    })
    observer.observe(document.body, { childList: true, subtree: true })
    const gate = deferred<void>()
    installWorld(sectionWorld({ gate: gate.promise }))
    renderNews('/news/newsline-7/section/Business', { options: quiet, strict: true })
    expect(await screen.findByTestId('news-loading')).toBeInTheDocument()
    await act(async () => { gate.resolve() })
    await screen.findByTestId('channel-not-found')
    observer.disconnect()
    expect(seen).toBe(false)
  })
})

describe('title and focus across routes (home, sections, an article, back)', () => {
  it('home -> section via the nav -> another section -> an article -> back -> home', async () => {
    installWorld(sectionWorld())
    renderNews('/news/newsline-7', { options: quiet, strict: true, shell: <Back /> })
    await expectPage('Newsline 7', 'Newsline 7')
    expect(currentEntry()).toEqual(['Home'])

    await userEvent.click(within(nav()).getByRole('link', { name: 'Local' }))
    await expectPage('Local', 'Local | Newsline 7')
    expect(currentEntry()).toEqual(['Local'])

    await userEvent.click(within(nav()).getByRole('link', { name: 'Public Safety' }))
    await expectPage('Public Safety', 'Public Safety | Newsline 7')
    expect(currentEntry()).toEqual(['Public Safety'])
    expect(screen.queryByText('Local A')).toBeNull()

    await userEvent.click(within(nav()).getByRole('link', { name: 'Local' }))
    await expectPage('Local', 'Local | Newsline 7')
    await userEvent.click(screen.getByRole('link', { name: 'Local A' }))
    await expectPage('Local A', 'Local A')
    expect(currentEntry()).toEqual([])

    await userEvent.click(screen.getByRole('button', { name: 'back' }))
    await expectPage('Local', 'Local | Newsline 7')

    await userEvent.click(within(nav()).getByRole('link', { name: 'Home' }))
    await expectPage('Newsline 7', 'Newsline 7')
  })

  it('the home\'s category heading links to its section page', async () => {
    installWorld(sectionWorld())
    renderNews('/news/newsline-7', { options: quiet, strict: true })
    await screen.findByRole('heading', { level: 1, name: 'Newsline 7' })
    const block = screen.getAllByTestId('category-block')
      .find(el => within(el).queryByRole('link', { name: 'Weather' }) !== null) as HTMLElement
    await userEvent.click(within(block).getByRole('link', { name: 'Weather' }))
    await expectPage('Weather', 'Weather | Newsline 7')
  })

  it('a cold section read: neutral loading, then focus on the section h1 and its title', async () => {
    const w = sectionWorld()
    installWorld(w)
    renderNews('/news/newsline-7/section/Local', {
      options: quiet,
      strict: true,
      shell: <Go to="/news/newsline-7/section/Weather" label="weather" />,
    })
    await expectPage('Local', 'Local | Newsline 7')
    const gate = deferred<void>()
    w.listGate = gate.promise
    await userEvent.click(screen.getByRole('button', { name: 'weather' }))
    await screen.findByTestId('news-loading')
    expect(document.querySelector('[data-skin-scope]')).toBeNull()
    await act(async () => { gate.resolve() })
    await expectPage('Weather', 'Weather | Newsline 7')
  })
})

describe('AC Live + burst', () => {
  it('at scroll top a live publish in this section merges in place; another section\'s is ignored', async () => {
    installWorld(sectionWorld())
    const stream = newStream()
    renderNews('/news/newsline-7/section/Local', { options: stream.options, strict: true })
    await screen.findByRole('link', { name: 'Local A' })
    publish(stream, fresh(1), fresh(2, 'Weather'))
    expect(await screen.findByRole('link', { name: 'Fresh 1' })).toBeInTheDocument()
    expect(screen.queryByText('Fresh 2')).toBeNull()
    expect(screen.queryByTestId('new-stories')).toBeNull()
  })

  it('scrolled away: held behind "N new stories" (this section only), merged at the top on click', async () => {
    installWorld(sectionWorld())
    const stream = newStream()
    renderNews('/news/newsline-7/section/Local', { options: stream.options, strict: true })
    await screen.findByRole('link', { name: 'Local A' })
    scrollTo(600)
    publish(stream, fresh(3), fresh(4, 'Weather'))
    const button = await screen.findByTestId('new-stories')
    expect(button).toHaveTextContent('1 new story')
    expect(screen.queryByText('Fresh 3')).toBeNull()
    await userEvent.click(button)
    const first = within(screen.getByTestId('section-list')).getAllByRole('heading', { level: 3 })[0]
    expect(first).toHaveTextContent('Fresh 3')
    expect(screen.queryByTestId('new-stories')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: 'Latest' }))
  })

  it('a retraction removes the row at once', async () => {
    installWorld(sectionWorld())
    const stream = newStream()
    renderNews('/news/newsline-7/section/Local', { options: stream.options, strict: true })
    await screen.findByRole('link', { name: 'Local A' })
    act(() => {
      stream.connection.emit('ContentRetracted', retractedFrame(A))
      stream.frames.tick()
    })
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Local A' })).toBeNull())
    expect(screen.getByRole('link', { name: 'Local B' })).toBeInTheDocument()
  })

  it('120 stories in a minute (plus other sections\' noise), scrolled away: none lost or duplicated', async () => {
    installWorld(sectionWorld())
    const stream = newStream()
    const { container } = renderNews('/news/newsline-7/section/Local', {
      options: stream.options,
      strict: true,
    })
    await screen.findByRole('link', { name: 'Local A' })
    scrollTo(600)
    const before = container.querySelector('[data-testid="section-main"]')?.innerHTML
    // Two a second for a minute, with a Weather story every fourth frame.
    for (let second = 0; second < 60; second += 1) {
      const n = 100 + second * 2
      const batch = [fresh(n), fresh(n + 1)]
      if (second % 4 === 0) batch.push(fresh(400 + second, 'Weather'))
      publish(stream, ...batch)
    }
    expect(await screen.findByTestId('new-stories')).toHaveTextContent('120 new stories')
    expect(container.querySelector('[data-testid="section-main"]')?.innerHTML).toBe(before)

    await userEvent.click(screen.getByTestId('new-stories'))
    await screen.findByRole('link', { name: 'Fresh 219' })
    for (let guard = 0; guard < 40; guard += 1) {
      const more = screen.queryByRole('button', { name: 'Load more' })
      if (more === null) break
      await userEvent.click(more)
    }
    const hrefs = within(screen.getByTestId('section-list')).getAllByRole('link')
      .map(link => link.getAttribute('href') ?? '')
    const expected = [
      ...Array.from({ length: 120 }, (_, i) => `/news/newsline-7/fresh-${219 - i}`),
      '/news/newsline-7/story-b',
      '/news/newsline-7/story-a',
    ]
    expect(hrefs.filter(href => href.includes('fresh-') || href.includes('story-')).sort())
      .toEqual([...expected].sort())
    expect(new Set(hrefs).size).toBe(hrefs.length) // nothing duplicated
    expect(hrefs.slice(0, 120)).toEqual(expected.slice(0, 120)) // newest first
    expect(screen.queryByText(/^Fresh 4\d\d$/)).toBeNull() // no Weather story leaked in
    expect(screen.queryByTestId('new-stories')).toBeNull()
  })
})

describe('AC Isolation: exercise scope', () => {
  it('an exercise switch resets the section: the new exercise\'s first list is shown, never as arrivals', async () => {
    const w = sectionWorld()
    installWorld(w)
    renderNews('/news/newsline-7/section/Local', {
      options: quiet,
      strict: true,
      shell: <Go to="/news/newsline-7/section/Local?switch=1" label="refresh" />,
    })
    await screen.findByRole('link', { name: 'Local A' })
    scrollTo(600)
    exercise.id = 'ex-2'
    w.lists['newsline-7'] = [
      summaryOf(articleFor(OUTLET, 'x-1', { headline: 'Other one', category: 'Local' })),
    ]
    await userEvent.click(screen.getByRole('button', { name: 'refresh' }))
    expect(await screen.findByRole('link', { name: 'Other one' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Local A' })).toBeNull()
    expect(screen.queryByTestId('new-stories')).toBeNull()
  })

  it('no link on a section page carries an exercise id', async () => {
    installWorld(sectionWorld())
    const { container } = renderNews('/news/newsline-7/section/Local', { options: quiet, strict: true })
    await screen.findByRole('heading', { level: 1, name: 'Local' })
    for (const a of container.querySelectorAll('a')) {
      expect(a.getAttribute('href')).toMatch(/^\/news\/newsline-7/)
      expect(a.getAttribute('href')).not.toMatch(/ex-1|exercise/i)
    }
  })

  it('times are scenario time: the pinned wall clock (2031) never shows', async () => {
    installWorld(sectionWorld())
    const { container } = renderNews('/news/newsline-7/section/Local', { options: quiet, strict: true })
    await screen.findByRole('link', { name: 'Local A' })
    expect(container.textContent).not.toMatch(/2031/)
    expect(container.querySelectorAll('[data-testid="section-list"] time').length).toBeGreaterThan(0)
  })
})

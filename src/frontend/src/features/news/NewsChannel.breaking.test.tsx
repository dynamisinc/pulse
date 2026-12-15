/**
 * News story 07 through the REAL `NewsChannel` (containers, hooks, guards; only the transport is
 * faked), rendered under <StrictMode> as the app runs: the article's breaking slot (with and
 * without breaking, set / change / clear live), the home lead's banner, the featured choice, and
 * the shell-owned alert bar left untouched.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { revisedFrame } from '@/features/channels/data/dataTestUtils'
import { installScenarioClock } from './article/articleTestSetup'
import {
  LEDGER,
  NEWSLINE,
  articleFor,
  installWorld,
  newStream,
  renderNews,
  summaryOf,
  world,
} from './newsMountTestUtils'
import { BREAKING_ANNOUNCE_DELAY_MS } from './breaking'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

installScenarioClock()

const quiet = { useViewTelemetry: () => undefined }
const withBreaking = (text: string | null) => ({
  payload: { breaking: text === null ? null : { text } },
})

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
})
afterEach(() => {
  Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 })
  vi.restoreAllMocks()
})

describe('article: breaking slot', () => {
  it.each([
    ['newsline-7', NEWSLINE, 'BREAKING NEWS', 'bar'],
    ['the-ledger', LEDGER, 'News Alert', 'rule'],
  ] as const)('%s: label from the skin, text verbatim, above the head', async (
    slug, outlet, label, style,
  ) => {
    const dto = articleFor(outlet, 'story-a', withBreaking('Levee breach <b>confirmed</b>'))
    installWorld(world({ outlets: [outlet], items: { [`${slug}/story-a`]: dto } }))
    const { container } = renderNews(`/news/${slug}/story-a`, { options: quiet, strict: true })
    const h1 = await screen.findByRole('heading', { level: 1, name: dto.headline })
    const banner = container.querySelector('[data-breaking-banner]')
    expect(banner).toHaveAttribute('data-breaking-style', style)
    expect(banner).toHaveTextContent(label)
    expect(banner?.querySelector('p')?.textContent).toBe('Levee breach <b>confirmed</b>')
    expect(banner?.querySelector('b')).toBeNull()
    expect(banner?.compareDocumentPosition(h1)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    // Nothing announced on first load, after the delay too.
    await act(async () => {
      await new Promise(r => setTimeout(r, BREAKING_ANNOUNCE_DELAY_MS + 100))
    })
    expect(screen.getByTestId('breaking-announcer')).toHaveTextContent('')
  })

  it.each([
    ['newsline-7', NEWSLINE],
    ['the-ledger', LEDGER],
  ] as const)('%s: null breaking renders no slot, spacing or landmark', async (slug, outlet) => {
    const dto = articleFor(outlet, 'story-a', withBreaking(null))
    installWorld(world({ outlets: [outlet], items: { [`${slug}/story-a`]: dto } }))
    const { container } = renderNews(`/news/${slug}/story-a`, { options: quiet, strict: true })
    await screen.findByRole('heading', { level: 1, name: dto.headline })
    expect(container.querySelector('[data-breaking-slot], [data-breaking-banner]')).toBeNull()
    expect(screen.queryByTestId('breaking-announcer')).toBeNull()
    // The head is not pushed down: the masthead header is followed straight by main.
    expect(container.querySelector('header')?.nextElementSibling?.tagName).toBe('MAIN')
  })

  it('live: set, change and clear without a reload; polite, spoken once each', async () => {
    const key = 'newsline-7/story-a'
    const first = articleFor(NEWSLINE, 'story-a', withBreaking(null))
    const w = world({ items: { [key]: first } })
    installWorld(w)
    const stream = newStream()
    const { container } = renderNews('/news/newsline-7/story-a', {
      options: { ...quiet, ...stream.options }, strict: true,
    })
    await screen.findByRole('heading', { level: 1, name: first.headline })
    const spoken: string[] = []
    const observer = new MutationObserver(() => {
      const text = container.querySelector('[data-testid="breaking-announcer"]')?.textContent ?? ''
      if (text !== '' && spoken[spoken.length - 1] !== text) spoken.push(text)
    })
    observer.observe(container, { childList: true, subtree: true, characterData: true })
    const revise = async (text: string | null) => {
      w.items[key] = { ...first, ...withBreaking(text) }
      await act(async () => {
        stream.connection.emit('ContentRevised', revisedFrame(first, { headline: first.headline }))
        stream.frames.tick()
      })
    }
    const wait = () => act(async () => {
      await new Promise(r => setTimeout(r, BREAKING_ANNOUNCE_DELAY_MS + 100))
    })

    await revise('Shelter-in-place ordered')
    await waitFor(() => expect(container.querySelector('[data-breaking-banner]')).not.toBeNull())
    expect(container.querySelector('[data-breaking-banner] p')?.textContent)
      .toBe('Shelter-in-place ordered')
    expect(spoken).toEqual([])
    await wait()
    expect(spoken).toEqual(['BREAKING NEWS Shelter-in-place ordered'])

    await revise('Shelter order lifted for zone 2')
    await waitFor(() => expect(container.querySelector('[data-breaking-banner] p')?.textContent)
      .toBe('Shelter order lifted for zone 2'))
    await wait()
    expect(spoken).toEqual([
      'BREAKING NEWS Shelter-in-place ordered',
      'BREAKING NEWS Shelter order lifted for zone 2',
    ])

    await revise(null)
    await waitFor(() => expect(container.querySelector('[data-breaking-slot]')).toBeNull())
    await wait()
    expect(spoken).toHaveLength(2)
    expect(container.querySelector('[aria-live="assertive"]')).toBeNull()
    observer.disconnect()
  })

  it('setting breaking leaves the shell-owned alert bar exactly as it was', async () => {
    const key = 'newsline-7/story-a'
    const first = articleFor(NEWSLINE, 'story-a', withBreaking(null))
    const w = world({ items: { [key]: first } })
    installWorld(w)
    const stream = newStream()
    renderNews('/news/newsline-7/story-a', {
      options: { ...quiet, ...stream.options },
      shell: <div data-testid="alert-bar" role="alert">Existing alert</div>,
      strict: true,
    })
    await screen.findByRole('heading', { level: 1, name: first.headline })
    const bar = screen.getByTestId('alert-bar')
    const before = bar.outerHTML
    w.items[key] = { ...first, ...withBreaking('Something happened') }
    await act(async () => {
      stream.connection.emit('ContentRevised', revisedFrame(first))
      stream.frames.tick()
    })
    await waitFor(() => expect(document.querySelector('[data-breaking-banner]')).not.toBeNull())
    expect(screen.getByTestId('alert-bar').outerHTML).toBe(before)
    // The only role="alert" on the page is the shell's own: the slot adds none.
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })
})

describe('article: sibling keys', () => {
  it('a breaking article logs no duplicate-key error (StrictMode, real slots and telemetry)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const dto = articleFor(NEWSLINE, 'story-a', withBreaking('Levee breach'))
    installWorld(world({ items: { 'newsline-7/story-a': dto } }))
    const { container } = renderNews('/news/newsline-7/story-a', { strict: true })
    await screen.findByRole('heading', { level: 1, name: dto.headline })
    expect(container.querySelector('[data-breaking-banner]')).not.toBeNull()
    const complaints = errors.mock.calls.filter(call => /same key/i.test(call.map(String).join(' ')))
    expect(complaints).toEqual([])
  })
})

describe('home: the lead shows the same banner', () => {
  const lead = (outlet: typeof NEWSLINE, text: string | null) =>
    articleFor(outlet, 'lead', {
      headline: 'The lead story',
      featured: true,
      publishedScenarioTime: '2026-12-02T15:00:00Z',
      ...withBreaking(text),
    })
  const other = (outlet: typeof NEWSLINE) =>
    articleFor(outlet, 'other', {
      headline: 'Another story',
      featured: false,
      publishedScenarioTime: '2026-12-02T15:30:00Z',
    })
  /** Rows now carry `payload` on the wire; `summaryOf` copies it from the full DTO. */
  const rowWithPayload = (dto: ReturnType<typeof lead>) => summaryOf(dto)

  it.each([
    ['newsline-7', NEWSLINE, 'BREAKING NEWS'],
    ['the-ledger', LEDGER, 'News Alert'],
  ] as const)('%s: rows WITH payload draw the banner above the lead', async (
    slug, outlet, label,
  ) => {
    const l = lead(outlet, 'Evacuation order <i>now</i>')
    installWorld(world({
      outlets: [outlet],
      lists: { [slug]: [rowWithPayload(l), summaryOf(other(outlet))] },
    }))
    const { container } = renderNews(`/news/${slug}`, { options: quiet, strict: true })
    await screen.findAllByRole('link', { name: 'The lead story' })
    const banners = container.querySelectorAll('[data-breaking-banner]')
    expect(banners).toHaveLength(1)
    expect(banners[0]).toHaveTextContent(label)
    expect(banners[0]?.querySelector('p')?.textContent).toBe('Evacuation order <i>now</i>')
    expect(banners[0]?.querySelector('i')).toBeNull()
    const home = screen.getByTestId('outlet-home')
    expect(within(home).getAllByRole('heading', { name: 'The lead story' }).length).toBeGreaterThan(0)
    // Same markup as the article's banner for the same skin: one shared component.
    expect(banners[0]?.getAttribute('data-breaking-style')).toBe(outlet === NEWSLINE ? 'bar' : 'rule')
  })

  it('rows WITHOUT payload (API behind the frontend) draw no banner, and the home still loads', async () => {
    const l = lead(NEWSLINE, 'Evacuation order')
    const { payload: _drop, ...bare } = summaryOf(l)
    const { payload: _drop2, ...bareOther } = summaryOf(other(NEWSLINE))
    installWorld(world({
      lists: { 'newsline-7': [bare as ReturnType<typeof summaryOf>, bareOther as ReturnType<typeof summaryOf>] },
    }))
    const { container } = renderNews('/news/newsline-7', { options: quiet, strict: true })
    await screen.findAllByRole('link', { name: 'The lead story' })
    expect(container.querySelector('[data-breaking-banner]')).toBeNull()
  })

  it('a lead without breaking text draws no banner (payload.breaking null)', async () => {
    const l = lead(NEWSLINE, null)
    installWorld(world({
      lists: { 'newsline-7': [rowWithPayload(l), summaryOf(other(NEWSLINE))] },
    }))
    const { container } = renderNews('/news/newsline-7', { options: quiet, strict: true })
    await screen.findAllByRole('link', { name: 'The lead story' })
    expect(container.querySelector('[data-breaking-banner]')).toBeNull()
  })
})

describe('home: the lead banner follows live frames', () => {
  const KEY = 'newsline-7'
  const leadDto = (text: string | null) =>
    articleFor(NEWSLINE, 'lead', {
      headline: 'The lead story',
      featured: true,
      publishedScenarioTime: '2026-12-02T15:00:00Z',
      ...withBreaking(text),
    })
  const otherDto = articleFor(NEWSLINE, 'other', {
    headline: 'Another story',
    featured: false,
    publishedScenarioTime: '2026-12-02T14:00:00Z',
  })
  const bannerText = (container: HTMLElement) =>
    container.querySelector('[data-breaking-banner] p')?.textContent ?? null
  const liveText = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('[aria-live]')).map(el => el.textContent ?? '').join('|')

  it('a revise adds, changes and removes the banner with no refetch, silently', async () => {
    const l = leadDto(null)
    const calls = installWorld(world({ lists: { [KEY]: [summaryOf(l), summaryOf(otherDto)] } }))
    const stream = newStream()
    const { container } = renderNews('/news/newsline-7', {
      options: { ...quiet, ...stream.options }, strict: true,
    })
    await screen.findAllByRole('link', { name: 'The lead story' })
    expect(bannerText(container)).toBeNull()
    const listReads = () => calls.filter(c => c.url === '/channels/news/content').length
    const reads = listReads()
    const regionsBefore = container.querySelectorAll('[aria-live]').length

    const revise = async (text: string | null) => {
      await act(async () => {
        stream.connection.emit('ContentRevised', revisedFrame(l, {
          headline: l.headline, payload: { breaking: text === null ? null : { text } },
        }))
        stream.frames.tick()
      })
    }
    await revise('Shelter-in-place ordered')
    await waitFor(() => expect(bannerText(container)).toBe('Shelter-in-place ordered'))
    await revise('Shelter order lifted for zone 2')
    await waitFor(() => expect(bannerText(container)).toBe('Shelter order lifted for zone 2'))
    // One banner only, above the lead, and no second announcement alongside "N new stories".
    expect(container.querySelectorAll('[data-breaking-banner]')).toHaveLength(1)
    await act(async () => {
      await new Promise(r => setTimeout(r, BREAKING_ANNOUNCE_DELAY_MS + 100))
    })
    expect(liveText(container)).not.toContain('Shelter')
    expect(container.querySelectorAll('[aria-live]').length).toBe(regionsBefore)

    await revise(null)
    await waitFor(() => expect(bannerText(container)).toBeNull())
    expect(container.querySelector('[data-breaking-banner]')).toBeNull()
    expect(listReads()).toBe(reads)
  })

  it('a revise frame without payload (old API) leaves the lead banner as it was', async () => {
    const l = leadDto('Levee breach')
    installWorld(world({ lists: { [KEY]: [summaryOf(l), summaryOf(otherDto)] } }))
    const stream = newStream()
    const { container } = renderNews('/news/newsline-7', {
      options: { ...quiet, ...stream.options }, strict: true,
    })
    await waitFor(() => expect(bannerText(container)).toBe('Levee breach'))
    const { payload: _omit, ...bare } = revisedFrame(l, { headline: 'Lead, rewritten' })
    await act(async () => {
      stream.connection.emit('ContentRevised', bare)
      stream.frames.tick()
    })
    await screen.findAllByRole('link', { name: 'Lead, rewritten' })
    expect(bannerText(container)).toBe('Levee breach')
  })

  it('a breaking story published while scrolled waits behind the button, then brings its banner', async () => {
    const l = leadDto(null)
    installWorld(world({ lists: { [KEY]: [summaryOf(l), summaryOf(otherDto)] } }))
    const stream = newStream()
    const { container } = renderNews('/news/newsline-7', {
      options: { ...quiet, ...stream.options }, strict: true,
    })
    await screen.findAllByRole('link', { name: 'The lead story' })
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 600 })
    fireEvent.scroll(window)
    const fresh = articleFor(NEWSLINE, 'fresh', {
      headline: 'Fresh breaking story',
      featured: true,
      publishedScenarioTime: '2026-12-02T16:00:00Z',
      ...withBreaking('Bridge closed'),
    })
    act(() => {
      stream.connection.emit('ContentPublished', summaryOf(fresh))
      stream.frames.tick()
    })
    const button = await screen.findByTestId('new-stories')
    // Pending: not on the page, so no banner yet and the lead has not moved.
    expect(screen.queryByText('Fresh breaking story')).toBeNull()
    expect(bannerText(container)).toBeNull()
    fireEvent.click(button)
    await screen.findAllByRole('link', { name: 'Fresh breaking story' })
    expect(bannerText(container)).toBe('Bridge closed')
    expect(within(screen.getByTestId('lead-story')).getByRole('heading', { level: 2 }))
      .toHaveTextContent('Fresh breaking story')
  })

  it('a published frame WITHOUT payload (old API) is accepted and draws no banner', async () => {
    installWorld(world({ lists: { [KEY]: [summaryOf(leadDto(null))] } }))
    const stream = newStream()
    const { container } = renderNews('/news/newsline-7', {
      options: { ...quiet, ...stream.options }, strict: true,
    })
    await screen.findAllByRole('link', { name: 'The lead story' })
    const { payload: _omit, ...bare } = summaryOf(articleFor(NEWSLINE, 'old', {
      headline: 'Old API story', publishedScenarioTime: '2026-12-02T09:00:00Z',
    }))
    act(() => {
      stream.connection.emit('ContentPublished', bare)
      stream.frames.tick()
    })
    await screen.findAllByRole('link', { name: 'Old API story' })
    expect(container.querySelector('[data-breaking-banner]')).toBeNull()
  })
})

describe('home: featured is read from items (no second read, no jump)', () => {
  const feat = articleFor(NEWSLINE, 'feat', {
    headline: 'Featured older story',
    featured: true,
    publishedScenarioTime: '2026-12-02T10:00:00Z',
  })
  const newer = articleFor(NEWSLINE, 'newer', {
    headline: 'Newest plain story',
    featured: false,
    publishedScenarioTime: '2026-12-02T15:00:00Z',
  })

  it('issues no featured=true read; the first featured row leads', async () => {
    const calls = installWorld(world({ lists: { 'newsline-7': [summaryOf(newer), summaryOf(feat)] } }))
    renderNews('/news/newsline-7', { options: quiet, strict: true })
    await screen.findAllByRole('link', { name: 'Featured older story' })
    expect(within(screen.getByTestId('lead-story')).getByRole('heading', { level: 2 }))
      .toHaveTextContent('Featured older story')
    const lists = calls.filter(c => c.url === '/channels/news/content')
    expect(lists.length).toBeGreaterThan(0)
    for (const call of lists) expect(call.params).not.toHaveProperty('featured')
  })

  it('a featured story arriving while scrolled waits behind the button: the lead does not move', async () => {
    installWorld(world({ lists: { 'newsline-7': [summaryOf(newer), summaryOf(feat)] } }))
    const stream = newStream()
    renderNews('/news/newsline-7', { options: { ...quiet, ...stream.options }, strict: true })
    await screen.findAllByRole('link', { name: 'Featured older story' })
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 600 })
    fireEvent.scroll(window)
    const fresh = articleFor(NEWSLINE, 'fresh-feat', {
      headline: 'Fresh featured', featured: true, publishedScenarioTime: '2026-12-02T16:00:00Z',
    })
    act(() => {
      stream.connection.emit('ContentPublished', summaryOf(fresh))
      stream.frames.tick()
    })
    await screen.findByTestId('new-stories')
    expect(within(screen.getByTestId('lead-story')).getByRole('heading', { level: 2 }))
      .toHaveTextContent('Featured older story')
    expect(screen.queryByText('Fresh featured')).toBeNull()
  })
})

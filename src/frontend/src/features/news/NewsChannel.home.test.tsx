/**
 * Story 02 review fixes, through the REAL `OutletHome` and containers: live arrivals at the top
 * and away from it (H1, H2), titles (M1), the neutral loading state (L2) and `onLoadMore`.
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient } from '@tanstack/react-query'
import { ChannelNotFound } from '@/features/channels'
import {
  deferred,
  retractedFrame,
} from '@/features/channels/data/dataTestUtils'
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
} from './newsMountTestUtils'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

installScenarioClock()

const A = articleFor(NEWSLINE, 'story-a')
const B = articleFor(NEWSLINE, 'story-b')
const quiet = { useViewTelemetry: () => undefined }

function scrollTo(y: number) {
  Object.defineProperty(window, 'scrollY', { configurable: true, value: y })
  fireEvent.scroll(window)
}
function fresh(n: number) {
  return articleFor(NEWSLINE, `fresh-${n}`, {
    headline: `Fresh ${n}`,
    publishedScenarioTime: '2026-12-02T16:00:00Z',
  })
}
type Stream = ReturnType<typeof newStream>
function publish(stream: Stream, ...items: ReturnType<typeof fresh>[]) {
  act(() => {
    for (const item of items) stream.connection.emit('ContentPublished', summaryOf(item))
    stream.frames.tick()
  })
}

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  scrollTo(0)
})
afterEach(() => {
  scrollTo(0)
  vi.restoreAllMocks()
})

describe('H1: a story arriving while the reader is at the top is merged, not hidden', () => {
  it('at scroll top a live publish appears in the list with no button', async () => {
    installWorld(world({ lists: { 'newsline-7': [summaryOf(A)] } }))
    const stream = newStream()
    renderNews('/news/newsline-7', { options: stream.options })
    await screen.findAllByRole('link', { name: A.headline })
    publish(stream, fresh(1))
    expect((await screen.findAllByRole('link', { name: 'Fresh 1' })).length).toBeGreaterThan(0)
    expect(screen.queryByTestId('new-stories')).toBeNull()
  })

  it('at the top after a warm-cache refetch (home -> article -> back) the new story shows', async () => {
    const w = world({
      lists: { 'newsline-7': [summaryOf(A)] },
      items: { 'newsline-7/story-a': A },
    })
    installWorld(w)
    renderNews('/news/newsline-7', {
      options: quiet,
      shell: <><Go to="/news/newsline-7/story-a" label="open" /><Go to="/news/newsline-7" label="back" /></>,
    })
    await screen.findAllByRole('link', { name: A.headline })
    await userEvent.click(screen.getByRole('button', { name: 'open' }))
    await screen.findByRole('heading', { level: 1, name: A.headline })
    w.lists['newsline-7'] = [summaryOf(fresh(2)), summaryOf(A)]
    await userEvent.click(screen.getByRole('button', { name: 'back' }))
    expect((await screen.findAllByRole('link', { name: 'Fresh 2' })).length).toBeGreaterThan(0)
    expect(screen.queryByTestId('new-stories')).toBeNull()
  })

  it('scrolled away it waits behind the button and merges on click', async () => {
    installWorld(world({ lists: { 'newsline-7': [summaryOf(A)] } }))
    const stream = newStream()
    renderNews('/news/newsline-7', { options: stream.options })
    await screen.findAllByRole('link', { name: A.headline })
    scrollTo(600)
    publish(stream, fresh(3))
    const button = await screen.findByTestId('new-stories')
    expect(button).toHaveTextContent('1 new story')
    expect(screen.queryByText('Fresh 3')).toBeNull()
    await userEvent.click(button)
    expect((await screen.findAllByRole('link', { name: 'Fresh 3' })).length).toBeGreaterThan(0)
    expect(screen.queryByTestId('new-stories')).toBeNull()
  })
})

describe('H2: the hold-back works from an empty start', () => {
  it('empty first load + scrolled away: held behind the button, the list does not move', async () => {
    installWorld(world({ lists: { 'newsline-7': [] } }))
    const stream = newStream()
    renderNews('/news/newsline-7', { options: stream.options })
    await screen.findByTestId('home-empty')
    scrollTo(600)
    publish(stream, fresh(1), fresh(2))
    expect(await screen.findByTestId('new-stories')).toHaveTextContent('2 new stories')
    expect(screen.getByTestId('home-empty')).toBeInTheDocument()
    expect(screen.queryByText('Fresh 1')).toBeNull()
    await userEvent.click(screen.getByTestId('new-stories'))
    expect((await screen.findAllByRole('link', { name: 'Fresh 1' })).length).toBeGreaterThan(0)
  })

  it('empty first load + at the top: shown at once', async () => {
    installWorld(world({ lists: { 'newsline-7': [] } }))
    const stream = newStream()
    renderNews('/news/newsline-7', { options: stream.options })
    await screen.findByTestId('home-empty')
    publish(stream, fresh(1))
    expect((await screen.findAllByRole('link', { name: 'Fresh 1' })).length).toBeGreaterThan(0)
    expect(screen.queryByTestId('new-stories')).toBeNull()
  })

  it('every baseline row retracted, then a publish: held', async () => {
    installWorld(world({ lists: { 'newsline-7': [summaryOf(A), summaryOf(B)] } }))
    const stream = newStream()
    renderNews('/news/newsline-7', { options: stream.options })
    await screen.findAllByRole('link', { name: A.headline })
    scrollTo(600)
    act(() => {
      stream.connection.emit('ContentRetracted', retractedFrame(A))
      stream.connection.emit('ContentRetracted', retractedFrame(B))
      stream.frames.tick()
    })
    await waitFor(() => expect(screen.queryByRole('link', { name: A.headline })).toBeNull())
    publish(stream, fresh(4))
    expect(await screen.findByTestId('new-stories')).toHaveTextContent('1 new story')
    expect(screen.queryByText('Fresh 4')).toBeNull()
  })

  it('a burst of 120 from an empty start, scrolled away, never moves the visible list', async () => {
    installWorld(world({ lists: { 'newsline-7': [] } }))
    const stream = newStream()
    const { container } = renderNews('/news/newsline-7', { options: stream.options })
    await screen.findByTestId('home-empty')
    scrollTo(600)
    const before = container.querySelector('[data-testid="home-main"]')?.innerHTML
    publish(stream, ...Array.from({ length: 120 }, (_, i) => fresh(100 + i)))
    expect(await screen.findByTestId('new-stories')).toHaveTextContent('120 new stories')
    expect(container.querySelector('[data-testid="home-main"]')?.innerHTML).toBe(before)
    await userEvent.click(screen.getByTestId('new-stories'))
    await screen.findAllByRole('link', { name: /^Fresh 1\d\d$/ })
    const hrefs = screen.getAllByRole('link').map(link => link.getAttribute('href'))
      .filter(href => href?.includes('fresh-'))
    expect(new Set(hrefs).size).toBeGreaterThan(0)
    expect(screen.queryByTestId('new-stories')).toBeNull()
  })
})

describe('onLoadMore returns the fetch promise; loadingMore follows it; older rows are known', () => {
  it('Load more shows a busy button while the older page loads, then its rows, never as arrivals', async () => {
    const gate = deferred<void>()
    const older = [summaryOf(articleFor(NEWSLINE, 'older-1', { headline: 'Older one' }))]
    installWorld(world({
      lists: { 'newsline-7': [summaryOf(A), summaryOf(B), summaryOf(articleFor(NEWSLINE, 'story-c'))] },
      olderRows: { 'newsline-7': older },
      olderGate: gate.promise,
    }))
    const stream = newStream()
    renderNews('/news/newsline-7', { options: stream.options })
    await screen.findAllByRole('link', { name: A.headline })
    scrollTo(600)
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    const busy = await screen.findByRole('button', { name: 'Loading…' })
    expect(busy).toBeDisabled()
    expect(busy).toHaveAttribute('aria-busy', 'true')
    await act(async () => { gate.resolve() })
    expect((await screen.findAllByRole('link', { name: 'Older one' })).length).toBeGreaterThan(0)
    expect(screen.queryByTestId('new-stories')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Loading…' })).toBeNull()
  })
})

describe('M1: titles', () => {
  const standalone = () => {
    const view = render(<MemoryRouter><ChannelNotFound /></MemoryRouter>)
    const title = document.title
    view.unmount()
    return title
  }

  it.each([
    ['unknown article', '/news/newsline-7/missing'],
    ['unknown outlet', '/news/nope/story-a'],
    ['unknown outlet home', '/news/nope'],
  ])('%s: cold and warm-cache arrivals keep ChannelNotFound\'s own title', async (_n, path) => {
    installWorld(world())
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
    })
    const expected = standalone()
    expect(expected).toBe('Page not found')

    const cold = renderNews(path, { options: quiet, client })
    await screen.findByTestId('channel-not-found')
    expect(document.title).toBe(expected)
    cold.unmount()

    document.title = 'previous'
    renderNews(path, { options: quiet, client })
    await screen.findByTestId('channel-not-found')
    await act(async () => { await Promise.resolve() })
    expect(document.title).toBe(expected)
  })

  it('the error states have a real title, not "Loading"', async () => {
    installWorld(world({ outlets: 'error' }))
    const first = renderNews('/news', { options: quiet })
    await screen.findByTestId('news-error')
    expect(document.title).toBe("We couldn't load this page")
    first.unmount()

    installWorld(world({ lists: { 'newsline-7': 'error' } }))
    renderNews('/news/newsline-7', { options: quiet })
    await screen.findByTestId('outlet-error')
    expect(document.title).toBe('Newsline 7')
  })
})

describe('L2: every not-found path looks the same before it resolves', () => {
  function watchForOutletScope() {
    let seen = false
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-skin-scope]') !== null) seen = true
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return { seen: () => seen, stop: () => observer.disconnect() }
  }

  it('an unknown article in a KNOWN outlet shows neutral loading, never an outlet scope', async () => {
    const gate = deferred<void>()
    installWorld(world({ itemGate: gate.promise }))
    const watch = watchForOutletScope()
    renderNews('/news/newsline-7/missing', { options: quiet })
    // The outlet list settles; the item read is still held.
    await waitFor(() => expect(screen.getByTestId('news-loading')).toBeInTheDocument())
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(screen.getByTestId('news-loading')).toBeInTheDocument()
    expect(document.querySelector('[data-skin-scope]')).toBeNull()
    gate.resolve()
    await screen.findByTestId('channel-not-found')
    watch.stop()
    expect(watch.seen()).toBe(false)
  })

  it('a found article swaps from the neutral loading state straight to the outlet scope', async () => {
    const gate = deferred<void>()
    installWorld(world({ itemGate: gate.promise, items: { 'newsline-7/story-a': A } }))
    renderNews('/news/newsline-7/story-a', { options: quiet })
    await screen.findByTestId('news-loading')
    expect(document.querySelector('[data-skin-scope]')).toBeNull()
    gate.resolve()
    await screen.findByRole('heading', { level: 1, name: A.headline })
    expect(document.querySelector('[data-skin-scope]')).not.toBeNull()
  })
})

/**
 * Story 08 (#725), mount level: corrections, the Updated stamp and the retraction tombstone
 * through the REAL `NewsChannel`, hooks, cache and (fake) stream, under `<StrictMode>` as the
 * app runs. Only the axios transport is faked (`newsMountTestUtils.tsx`).
 *
 * HOW THE FOUNDATION DELIVERS A CHANGE (read, then proved here): `ContentRevised` carries no
 * body, so `useContentItem` REFETCHES the item through its throttled scheduler and the same
 * page re-renders in place (no remount). `ContentRetracted` swaps the cached item for its
 * tombstone synchronously (`retractContent`) and remembers the retraction so a stale in-flight
 * read cannot bring the article back; one revalidation follows.
 *
 * The two-worlds gate reads this file as text: no banned import is ever written here.
 */
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ChannelContentDto,
  ChannelContentTombstoneDto,
} from '@/features/channels'
import {
  deferred,
  retractedFrame,
  revisedFrame,
} from '@/features/channels/data/dataTestUtils'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { installScenarioClock } from './article/articleTestSetup'
import './index'
import {
  Go,
  LEDGER,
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
afterEach(() => vi.restoreAllMocks())

const quiet = { useViewTelemetry: () => undefined }
const BODY = 'The hydrant main failed on Elm Street.'
const NEW_BODY = 'Crews restored pressure to the Elm Street main.'
const PATH = '/news/newsline-7/story-a'
const KEY = 'newsline-7/story-a'

const published = (over: Partial<ChannelContentDto> = {}) =>
  articleFor(NEWSLINE, 'story-a', { bodyHtml: `<p>${BODY}</p>`, revisions: [], ...over })

function tombstoneOf(
  dto: ChannelContentDto,
  retractedScenarioTime = '2026-12-02T16:00:00Z',
): ChannelContentTombstoneDto {
  return {
    id: dto.id,
    channelId: dto.channelId,
    kind: dto.kind,
    outlet: dto.outlet,
    slug: dto.slug,
    permalink: dto.permalink,
    state: 'retracted',
    retractedScenarioTime,
  }
}

const liveRegion = (container: HTMLElement) =>
  container.querySelector('[data-news-channel] > [aria-live="polite"]') as HTMLElement

describe('a story with corrections', () => {
  it.each([
    ['Newsline 7', NEWSLINE, 'newsline7', 'Correction'],
    ['the Courier-Ledger', LEDGER, 'courier-ledger', "Editor's note"],
  ])('shows the skin-labelled note in %s, in scenario time, and passes axe', async (_n, outlet, _k, label) => {
    const item = articleFor(outlet, 'story-a', {
      bodyHtml: `<p>${BODY}</p>`,
      updatedScenarioTime: '2026-12-02T15:30:00Z',
      revisions: [
        { number: 2, kind: 'correction', scenarioTime: '2026-12-02T15:30:00Z', note: 'Second.' },
        { number: 1, kind: 'correction', scenarioTime: '2026-12-02T15:10:00Z', note: 'First.' },
      ],
    })
    installWorld(world({ outlets: [outlet], items: { [`${outlet.slug}/story-a`]: item } }))
    const { container } = renderNews(`/news/${outlet.slug}/story-a`, { options: quiet, strict: true })
    const section = await screen.findByRole('note', { name: 'Corrections to this story' })
    const notes = section.querySelectorAll('li')
    expect(notes).toHaveLength(2)
    expect(notes[0]).toHaveTextContent('First.')
    expect(notes[1]).toHaveTextContent('Second.')
    expect(notes[0]).toHaveTextContent(label)
    expect(notes[0]?.querySelector('time')?.getAttribute('datetime')).toBe('2026-12-02T15:10:00Z')
    expect(section.closest('[data-skin-scope]')).not.toBeNull()
    // Nothing announced on first load: only the title.
    await waitFor(() => expect(liveRegion(container)).toHaveTextContent(item.headline))
    expect(liveRegion(container).textContent).not.toContain('Correction added')
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('renders note text and labels with markup characters inert', async () => {
    const evil = '<img src=x onerror="alert(1)"> & <b>x</b>'
    installWorld(world({
      items: {
        [KEY]: published({
          revisions: [{ number: 1, kind: 'correction', scenarioTime: '2026-12-02T15:10:00Z', note: evil }],
        }),
      },
    }))
    const { container } = renderNews(PATH, { options: quiet, strict: true })
    const section = await screen.findByRole('note', { name: 'Corrections to this story' })
    expect(section.textContent).toContain(evil)
    expect(section.querySelector('img, b')).toBeNull()
    expect(container.querySelector('[data-article-slot="correction"] img')).toBeNull()
  })
})

describe('a silently rewritten story', () => {
  it('shows the new body and the Updated stamp, and nothing else about the rewrite', async () => {
    installWorld(world({
      items: { [KEY]: published({ bodyHtml: `<p>${NEW_BODY}</p>`, updatedScenarioTime: '2026-12-02T15:50:00Z' }) },
    }))
    const { container } = renderNews(PATH, { options: quiet, strict: true })
    await screen.findByText(NEW_BODY)
    expect(screen.getByTestId('scenario-dateline-updated')).toHaveTextContent('Updated')
    expect(screen.queryByRole('note')).toBeNull()
    expect(container.querySelector('[data-correction-slot], [data-correction-note]')).toBeNull()
    expect(liveRegion(container).textContent).not.toMatch(/correct|updated|rewrit/i)
  })
})

describe('a retracted permalink on first load', () => {
  it('is the tombstone in the outlet skin: masthead, notice, time, one h1, focus, title', async () => {
    const dto = published()
    installWorld(world({ items: { [KEY]: tombstoneOf(dto) } }))
    const { container } = renderNews(PATH, { options: quiet, strict: true })
    const h1 = await screen.findByRole('heading', { level: 1, name: 'This story is no longer available' })
    expect(container.querySelectorAll('h1')).toHaveLength(1)
    await waitFor(() => expect(document.activeElement).toBe(h1))
    expect(document.title).toBe('This story is no longer available')
    expect(h1.closest('[data-skin-scope]')).not.toBeNull()
    const notice = container.querySelector('[data-retraction-notice]') as HTMLElement
    expect(notice).toHaveTextContent('This story has been taken down by the newsroom.')
    expect(notice.querySelector('time')?.getAttribute('datetime')).toBe('2026-12-02T16:00:00Z')
    expect(notice.textContent).toContain('11:00 AM')
    // Masthead present; no headline, body, footer, article or share/link affordance in main.
    expect(container.querySelector('header')).not.toBeNull()
    expect(container.textContent).not.toContain(dto.headline)
    expect(container.textContent).not.toContain(BODY)
    expect(container.querySelector('article, footer')).toBeNull()
    expect(container.querySelector('main a, main button')).toBeNull()
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('wears the Courier-Ledger voice in the Courier-Ledger', async () => {
    const dto = articleFor(LEDGER, 'story-a')
    installWorld(world({ outlets: [LEDGER], items: { 'the-ledger/story-a': tombstoneOf(dto) } }))
    const { container } = renderNews('/news/the-ledger/story-a', { options: quiet, strict: true })
    await screen.findByRole('heading', { level: 1, name: 'This story is no longer available' })
    const notice = container.querySelector('[data-retraction-notice]') as HTMLElement
    expect(notice).toHaveTextContent('This article has been withdrawn by the editors.')
    expect(notice).toHaveTextContent('Withdrawn')
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('a missing permalink is still the bare not-found (the tombstone is for a read the server answered)', async () => {
    installWorld(world({ items: {} }))
    const { container } = renderNews('/news/newsline-7/never-existed', { options: quiet, strict: true })
    await screen.findByTestId('channel-not-found')
    expect(container.querySelector('[data-retraction-notice]')).toBeNull()
    expect(container.querySelector('[data-skin-scope]')).toBeNull()
  })
})

describe('live revise (ContentRevised -> refetch -> same page, updated in place)', () => {
  async function openPublished(item: ChannelContentDto) {
    const w = world({ items: { [KEY]: item } })
    installWorld(w)
    const stream = newStream()
    const view = renderNews(PATH, { options: { ...stream.options, ...quiet }, strict: true })
    await screen.findByText(BODY)
    return { w, stream, ...view }
  }

  async function reviseTo(
    ctx: Awaited<ReturnType<typeof openPublished>>,
    next: ChannelContentDto,
  ) {
    ctx.w.items[KEY] = next
    act(() => {
      ctx.stream.connection.emit('ContentRevised', revisedFrame(next, {
        updatedScenarioTime: next.updatedScenarioTime,
        headline: next.headline,
      }))
      ctx.stream.frames.tick()
    })
  }

  it('a new correction appears in place, announced once, without remounting the page', async () => {
    const first = published()
    const ctx = await openPublished(first)
    const article = ctx.container.querySelector('article') as HTMLElement
    const h1 = ctx.container.querySelector('h1') as HTMLElement
    expect(screen.queryByRole('note')).toBeNull()
    await waitFor(() => expect(liveRegion(ctx.container)).toHaveTextContent(first.headline))

    const region = liveRegion(ctx.container)
    const spoken: string[] = []
    const counter = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) spoken.push(node.textContent ?? '')
        if (record.type === 'characterData') spoken.push(record.target.textContent ?? '')
      }
    })
    counter.observe(region, { childList: true, subtree: true, characterData: true })
    await reviseTo(ctx, published({
      updatedScenarioTime: '2026-12-02T15:30:00Z',
      revisions: [{ number: 1, kind: 'correction', scenarioTime: '2026-12-02T15:30:00Z', note: 'It was Oak Street.' }],
    }))
    await screen.findByText('It was Oak Street.')
    expect(liveRegion(ctx.container)).toHaveTextContent('Correction added to this story')
    // Announced exactly ONCE (counted, not just present), and the headline was not re-spoken.
    expect(spoken.filter(text => text.includes('Correction added'))).toHaveLength(1)
    expect(spoken.filter(text => text.includes(first.headline))).toHaveLength(0)
    counter.disconnect()
    expect(screen.getByTestId('scenario-dateline-updated')).toBeInTheDocument()
    // Same DOM nodes: nothing remounted, so the browser keeps the scroll position.
    expect(ctx.container.querySelector('article')).toBe(article)
    expect(ctx.container.querySelector('h1')).toBe(h1)

    // A second correction is announced again (once), and the same data again is not.
    const text = liveRegion(ctx.container).textContent
    await reviseTo(ctx, published({
      updatedScenarioTime: '2026-12-02T15:40:00Z',
      revisions: [
        { number: 1, kind: 'correction', scenarioTime: '2026-12-02T15:30:00Z', note: 'It was Oak Street.' },
        { number: 2, kind: 'correction', scenarioTime: '2026-12-02T15:40:00Z', note: 'And 4 p.m.' },
      ],
    }))
    await screen.findByText('And 4 p.m.')
    expect(liveRegion(ctx.container).textContent).not.toBe(text)
    expect(liveRegion(ctx.container)).toHaveTextContent('Correction added to this story')
  })

  it('a silent rewrite changes the body and the stamp and announces nothing', async () => {
    const first = published()
    const ctx = await openPublished(first)
    const article = ctx.container.querySelector('article') as HTMLElement
    await waitFor(() => expect(liveRegion(ctx.container)).toHaveTextContent(first.headline))
    const before = liveRegion(ctx.container).textContent

    await reviseTo(ctx, published({
      bodyHtml: `<p>${NEW_BODY}</p>`,
      headline: 'A rewritten headline',
      updatedScenarioTime: '2026-12-02T15:50:00Z',
    }))
    await screen.findByText(NEW_BODY)
    expect(screen.queryByText(BODY)).toBeNull()
    expect(screen.getByTestId('scenario-dateline-updated')).toHaveTextContent('Updated')
    expect(screen.queryByRole('note')).toBeNull()
    expect(ctx.container.querySelector('article')).toBe(article)
    // The headline changed on the page and in the tab title, but nothing was spoken.
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('A rewritten headline')
    expect(document.title).toBe('A rewritten headline')
    expect(liveRegion(ctx.container).textContent).toBe(before)
  })
})

describe('live retraction (ContentRetracted)', () => {
  /** Every text a node added to the document after `mark()`; the body must never be among them. */
  function watchAdditions(root: HTMLElement) {
    const added: string[] = []
    const observer = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) added.push(node.textContent ?? '')
        if (record.type === 'characterData') added.push(record.target.textContent ?? '')
      }
    })
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    return { added, stop: () => observer.disconnect() }
  }

  type CacheHolder = { getQueryCache: () => { getAll: () => { state: { data: unknown } }[] } }
  const cachedText = (client: CacheHolder) =>
    JSON.stringify(client.getQueryCache().getAll().map(query => query.state.data))

  it('turns the open page into the tombstone: body gone from the DOM and from the query cache', async () => {
    const dto = published()
    const w = world({ items: { [KEY]: dto } })
    installWorld(w)
    const stream = newStream()
    const options = { ...stream.options, ...quiet }
    const { container, client } = renderNews(PATH, { options, strict: true })
    await screen.findByText(BODY)
    expect(cachedText(client)).toContain(BODY)
    // A body link holds focus: the retraction removes it, and focus must not be lost to <body>.
    const bodyNode = screen.getByText(BODY)
    bodyNode.tabIndex = 0
    bodyNode.focus()
    expect(document.activeElement).toBe(bodyNode)

    w.items[KEY] = tombstoneOf(dto)
    const watch = watchAdditions(document.body)
    act(() => {
      stream.connection.emit('ContentRetracted', retractedFrame(dto))
      stream.frames.tick()
    })
    // Synchronously after the frame (before any refetch settles): gone everywhere.
    expect(screen.queryByText(BODY)).toBeNull()
    expect(container.textContent).not.toContain(BODY)
    expect(container.textContent).not.toContain(dto.headline)
    expect(cachedText(client)).not.toContain(BODY)
    expect(cachedText(client)).not.toContain(dto.headline)
    expect(document.title).toBe('This story is no longer available')

    const h1 = await screen.findByRole('heading', { level: 1, name: 'This story is no longer available' })
    expect(container.querySelector('[data-retraction-notice]')).not.toBeNull()
    expect(container.querySelector('article, footer')).toBeNull()
    expect(document.activeElement).toBe(h1)
    // The headline's announcement in the live region was replaced too.
    expect(liveRegion(container).textContent).not.toContain(dto.headline)
    expect(liveRegion(container)).toHaveTextContent('This story is no longer available')

    // The follow-up revalidation returns the tombstone: still no body, at any later mutation.
    watch.stop()
    for (const text of watch.added) {
      expect(text).not.toContain(BODY)
      expect(text).not.toContain(dto.headline)
    }
    expect(cachedText(client)).not.toContain(BODY)
  })

  it('a read already in flight with the stale body cannot bring the article back', async () => {
    const dto = published()
    const w = world({ items: { [KEY]: dto } })
    installWorld(w)
    const stream = newStream()
    const options = { ...stream.options, ...quiet }
    const { container, client } = renderNews(PATH, { options, strict: true })
    await screen.findByText(BODY)

    // Timers are faked from here: the foundation's throttle window is driven, never waited on.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(Date.parse('2031-01-01T00:00:00Z'))
    const flush = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    // A ContentRevised starts a refetch that is held; it will resolve with the STALE body.
    const held = deferred<ChannelContentDto>()
    w.items[KEY] = held.promise
    act(() => {
      stream.connection.emit('ContentRevised', revisedFrame(dto))
      stream.frames.tick()
    })
    await flush()
    const watch = watchAdditions(document.body)
    act(() => {
      stream.connection.emit('ContentRetracted', retractedFrame(dto))
      stream.frames.tick()
    })
    expect(container.textContent).not.toContain(BODY)

    w.items[KEY] = tombstoneOf(dto)
    await act(async () => { held.resolve(dto) })
    await flush()
    // The in-flight read was cancelled by the retraction: its stale body never reached the cache.
    expect(cachedText(client)).not.toContain(BODY)
    expect(container.textContent).not.toContain(BODY)
    expect(screen.getByRole('heading', { level: 1, name: 'This story is no longer available' }))
      .toBeInTheDocument()
    // The follow-up revalidation still runs one window later.
    await flush(2100)
    expect(cachedText(client)).not.toContain(BODY)
    watch.stop()
    for (const text of watch.added) expect(text).not.toContain(BODY)
  })

  it('navigating away and back inside the window never shows the retracted article again', async () => {
    const dto = published()
    const other = articleFor(NEWSLINE, 'story-b')
    const w = world({ items: { [KEY]: dto, 'newsline-7/story-b': other } })
    installWorld(w)
    const stream = newStream()
    const options = { ...stream.options, ...quiet }
    const { container, client } = renderNews(PATH, {
      options,
      strict: true,
      shell: <><Go to="/news/newsline-7/story-b" label="go b" /><Go to={PATH} label="go a" /></>,
    })
    await screen.findByText(BODY)

    // 1. a revise refetch is held; 2. the retraction arrives; 3. the stale body resolves.
    const held = deferred<ChannelContentDto>()
    w.items[KEY] = held.promise
    act(() => {
      stream.connection.emit('ContentRevised', revisedFrame(dto))
      stream.frames.tick()
    })
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument())
    act(() => {
      stream.connection.emit('ContentRetracted', retractedFrame(dto))
      stream.frames.tick()
    })
    await act(async () => { held.resolve(dto) })
    expect(cachedText(client)).not.toContain(BODY)

    // 4. the reader opens another article and comes back; the remount's read is held, so ONLY the
    // cache can be what the page shows first. Record every title write and every added node.
    const titles: string[] = []
    const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'title')
    Object.defineProperty(document, 'title', {
      configurable: true,
      get: () => descriptor?.get?.call(document) as string,
      set: (value: string) => {
        titles.push(value)
        descriptor?.set?.call(document, value)
      },
    })
    const watch = watchAdditions(document.body)
    const remountRead = deferred<ChannelContentDto | ChannelContentTombstoneDto>()
    w.items[KEY] = remountRead.promise as Promise<ChannelContentDto>
    await userEvent.click(screen.getByRole('button', { name: 'go b' }))
    await screen.findByRole('heading', { level: 1, name: other.headline })
    await userEvent.click(screen.getByRole('button', { name: 'go a' }))
    await screen.findByRole('heading', { level: 1, name: 'This story is no longer available' })
    expect(container.textContent).not.toContain(BODY)
    expect(cachedText(client)).not.toContain(BODY)
    await act(async () => { remountRead.resolve(tombstoneOf(dto) as unknown as ChannelContentDto) })

    watch.stop()
    delete (document as { title?: string }).title
    for (const text of watch.added) {
      expect(text).not.toContain(BODY)
      expect(text).not.toContain(dto.headline)
    }
    expect(titles).not.toContain(dto.headline)
    expect(document.title).toBe('This story is no longer available')
    expect(cachedText(client)).not.toContain(BODY)
  })
})

describe('re-opening a story is not "a correction arriving while the page is open" (W-001)', () => {
  const lines = (container: HTMLElement) => {
    const region = liveRegion(container)
    const texts: string[] = []
    const observer = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) texts.push(node.textContent ?? '')
        if (record.type === 'characterData') texts.push(record.target.textContent ?? '')
      }
    })
    observer.observe(region, { childList: true, subtree: true, characterData: true })
    return {
      count: () => texts.filter(text => text.includes('Correction added')).length,
      stop: () => observer.disconnect(),
    }
  }

  it('a correction added while the reader was away is not announced on return', async () => {
    const first = published()
    const other = articleFor(NEWSLINE, 'story-b')
    const w = world({ items: { [KEY]: first, 'newsline-7/story-b': other } })
    installWorld(w)
    const stream = newStream()
    const { container } = renderNews(PATH, {
      options: { ...stream.options, ...quiet },
      strict: true,
      shell: <><Go to="/news/newsline-7/story-b" label="go b" /><Go to={PATH} label="go a" /></>,
    })
    await screen.findByText(BODY)
    await userEvent.click(screen.getByRole('button', { name: 'go b' }))
    await screen.findByRole('heading', { level: 1, name: other.headline })

    w.items[KEY] = published({
      updatedScenarioTime: '2026-12-02T15:30:00Z',
      revisions: [{ number: 1, kind: 'correction', scenarioTime: '2026-12-02T15:30:00Z', note: 'Added away.' }],
    })
    const watch = lines(container)
    await userEvent.click(screen.getByRole('button', { name: 'go a' }))
    await screen.findByText('Added away.')
    watch.stop()
    expect(watch.count()).toBe(0)
    expect(liveRegion(container)).toHaveTextContent(first.headline)
    expect(liveRegion(container).textContent).not.toContain('Correction added')

    // After the first read settled, a correction arriving by frame is announced exactly once.
    const watchLive = lines(container)
    w.items[KEY] = published({
      updatedScenarioTime: '2026-12-02T15:40:00Z',
      revisions: [
        { number: 1, kind: 'correction', scenarioTime: '2026-12-02T15:30:00Z', note: 'Added away.' },
        { number: 2, kind: 'correction', scenarioTime: '2026-12-02T15:40:00Z', note: 'Added live.' },
      ],
    })
    act(() => {
      stream.connection.emit('ContentRevised', revisedFrame(published()))
      stream.frames.tick()
    })
    await screen.findByText('Added live.')
    watchLive.stop()
    expect(watchLive.count()).toBe(1)
  })
})

describe('the retracted headline and the tombstone never coexist (layout-effect announcement)', () => {
  it('at no observable commit does the live region still hold the headline beside the tombstone', async () => {
    const dto = published()
    const w = world({ items: { [KEY]: dto } })
    installWorld(w)
    const stream = newStream()
    const options = { ...stream.options, ...quiet }
    const { container } = renderNews(PATH, { options, strict: true })
    await screen.findByText(BODY)
    await waitFor(() => expect(liveRegion(container)).toHaveTextContent(dto.headline))
    w.items[KEY] = tombstoneOf(dto)

    // Outside React's act environment a commit's passive effects are NOT flushed with it, so a
    // microtask observer sees each committed DOM as the browser would between commit and paint.
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const previous = env.IS_REACT_ACT_ENVIRONMENT
    env.IS_REACT_ACT_ENVIRONMENT = false
    const coexisted: string[] = []
    const observer = new MutationObserver(() => {
      const tombstone = container.querySelector('[data-retraction-notice]') !== null
      const region = liveRegion(container).textContent ?? ''
      if (tombstone && region.includes(dto.headline)) coexisted.push(region)
    })
    observer.observe(container, { childList: true, subtree: true, characterData: true })
    try {
      stream.connection.emit('ContentRetracted', retractedFrame(dto))
      stream.frames.tick()
      await waitFor(() => expect(container.querySelector('[data-retraction-notice]')).not.toBeNull())
      await waitFor(() => expect(liveRegion(container).textContent).not.toContain(dto.headline))
    } finally {
      observer.disconnect()
      env.IS_REACT_ACT_ENVIRONMENT = previous
    }
    expect(coexisted).toEqual([])
  })
})

describe('a retraction heard by NO mounted page is never shown from the cache (CR-1)', () => {
  /** Every text node added to the document, and every `document.title` write, while recording. */
  function record() {
    const added: string[] = []
    const observer = new MutationObserver(records => {
      for (const entry of records) {
        for (const node of entry.addedNodes) added.push(node.textContent ?? '')
        if (entry.type === 'characterData') added.push(entry.target.textContent ?? '')
      }
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    const titles: string[] = []
    const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'title')
    Object.defineProperty(document, 'title', {
      configurable: true,
      get: () => descriptor?.get?.call(document) as string,
      set: (value: string) => {
        titles.push(value)
        descriptor?.set?.call(document, value)
      },
    })
    return {
      added,
      titles,
      stop: () => {
        observer.disconnect()
        delete (document as { title?: string }).title
      },
    }
  }

  async function run(away: 'story-b' | 'home', remountRead: 'tombstone' | 'rejects') {
    const dto = published()
    const other = articleFor(NEWSLINE, 'story-b')
    const w = world({
      items: { [KEY]: dto, 'newsline-7/story-b': other },
      lists: { 'newsline-7': [summaryOf(dto), summaryOf(other)] },
    })
    installWorld(w)
    const stream = newStream()
    const { container } = renderNews(PATH, {
      options: { ...stream.options, ...quiet },
      strict: true,
      shell: (
        <>
          <Go to={away === 'home' ? '/news/newsline-7' : '/news/newsline-7/story-b'} label="go away" />
          <Go to={PATH} label="go a" />
        </>
      ),
    })
    await screen.findByText(BODY)
    await userEvent.click(screen.getByRole('button', { name: 'go away' }))
    if (away === 'home') await screen.findAllByRole('link', { name: other.headline })
    else await screen.findByRole('heading', { level: 1, name: other.headline })

    // The retraction arrives while no hook for A is mounted.
    act(() => {
      stream.connection.emit('ContentRetracted', retractedFrame(dto))
      stream.frames.tick()
    })
    let resolveHeld!: (value: ChannelContentDto) => void
    let rejectHeld!: (reason: Error) => void
    w.items[KEY] = new Promise<ChannelContentDto>((resolve, reject) => {
      resolveHeld = resolve
      rejectHeld = reject
    })
    const rec = record()
    await userEvent.click(screen.getByRole('button', { name: 'go a' }))
    // The remount read is held: only the CACHE could be showing anything about A.
    await waitFor(() => expect(screen.queryByText(other.headline)).toBeNull())
    expect(container.textContent).not.toContain(BODY)
    expect(container.textContent).not.toContain(dto.headline)
    expect(document.title).not.toContain(dto.headline)
    if (remountRead === 'tombstone') {
      await act(async () => { resolveHeld(tombstoneOf(dto) as unknown as ChannelContentDto) })
      await screen.findByRole('heading', { level: 1, name: 'This story is no longer available' })
    } else {
      await act(async () => { rejectHeld(new Error('network down')) })
      await waitFor(() => expect(container.querySelector('[data-article-state]')).not.toBeNull())
    }
    rec.stop()
    for (const text of rec.added) {
      expect(text).not.toContain(BODY)
      expect(text).not.toContain(dto.headline)
    }
    expect(rec.titles).not.toContain(dto.headline)
    expect(container.textContent).not.toContain(BODY)
    return { container, rec }
  }

  it('A -> B -> retract A -> back to A: loading, then the tombstone', async () => {
    await run('story-b', 'tombstone')
  })
  it('A -> home -> retract A -> back to A: loading, then the tombstone', async () => {
    await run('home', 'tombstone')
  })
  it('the held read REJECTS: still no body or headline (an error state, not the cached article)', async () => {
    await run('story-b', 'rejects')
  })
})

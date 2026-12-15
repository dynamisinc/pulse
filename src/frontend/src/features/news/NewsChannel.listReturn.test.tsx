/**
 * Mount level: coming BACK to an outlet home or section page never shows a retracted story from
 * the cached list (Critical; the list twin of the CR-1 article test in
 * `NewsChannel.revisions.test.tsx`). The REAL `NewsChannel`, hooks, cache and (fake) stream under
 * `<StrictMode>`; only the axios transport is faked (`newsMountTestUtils.tsx`).
 *
 * A reader opens the page (its list is cached), leaves, story A is retracted (the article page
 * heard it, or nothing was listening), and the reader returns while the list read is HELD or
 * FAILS. From just before the return click until after the read settles, every DOM node added,
 * every `document.title` write and every live-region write is recorded: A's headline and dek must
 * be in none of them. On return the page reads as a first load: "Loading", then the rows, no
 * "N new stories" control for rows the reader had already seen, one title announcement.
 *
 * The two-worlds gate reads this file as text: no banned import is ever written here.
 */
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { retractedFrame } from '@/features/channels/data/dataTestUtils'
import { installScenarioClock } from './article/articleTestSetup'
import './index'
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
afterEach(() => vi.restoreAllMocks())

const quiet = { useViewTelemetry: () => undefined }
const A_DEK = 'Secret dek of story A: the hydrant main.'
const story = (slug: string, over = {}) => articleFor(NEWSLINE, slug, {
  category: 'Local', dek: `Dek of ${slug}`, bodyHtml: `<p>Body of ${slug}.</p>`, revisions: [], ...over,
})
const NBSP = /\u00a0/g

/** Every node added, every `document.title` write, every live-region write. */
function record(container: HTMLElement) {
  const added: string[] = []
  const observer = new MutationObserver(records => {
    for (const entry of records) {
      for (const node of entry.addedNodes) added.push(node.textContent ?? '')
      // A text node inserted and changed before this callback ran: keep what it held BEFORE the
      // change too (`oldValue`), not only what it holds now.
      if (entry.type === 'characterData') {
        added.push(entry.target.textContent ?? '', entry.oldValue ?? '')
      }
    }
  })
  observer.observe(document.body, {
    childList: true, subtree: true, characterData: true, characterDataOldValue: true,
  })
  const region = container.querySelector('[data-news-channel] > [aria-live="polite"]') as HTMLElement
  const announced: string[] = []
  const announcedBefore: string[] = []
  const regionObserver = new MutationObserver(records => {
    announced.push(region.textContent ?? '')
    for (const entry of records) if (entry.oldValue !== null) announcedBefore.push(entry.oldValue)
  })
  regionObserver.observe(region, {
    childList: true, subtree: true, characterData: true, characterDataOldValue: true,
  })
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
    announced,
    announcedBefore,
    stop: () => {
      observer.takeRecords()
      observer.disconnect()
      regionObserver.disconnect()
      delete (document as { title?: string }).title
    },
  }
}

type Page = 'home' | 'section'
type How = 'heard' | 'away'
type Read = 'fresh' | 'rejects'

async function run(page: Page, how: How, read: Read) {
  const pagePath = page === 'home' ? '/news/newsline-7' : '/news/newsline-7/section/Local'
  const a = story('story-a', { dek: A_DEK, headline: 'Hydrant main fails on Elm Street' })
  const b = story('story-b', { headline: 'Council meets tonight' })
  const c = story('story-c', { headline: 'Bridge reopens' })
  const w = world({
    items: { 'newsline-7/story-a': a, 'newsline-7/story-b': b },
    lists: { 'newsline-7': [summaryOf(a), summaryOf(b), summaryOf(c)] },
  })
  installWorld(w)
  const stream = newStream()
  const { container } = renderNews(pagePath, {
    options: { ...stream.options, ...quiet },
    strict: true,
    shell: (
      <>
        <Go to="/news/newsline-7/story-a" label="go a" />
        <Go to="/news/newsline-7/story-b" label="go b" />
        <Go to={pagePath} label="go page" />
      </>
    ),
  })
  await screen.findAllByText(a.headline)

  if (how === 'heard') {
    await userEvent.click(screen.getByRole('button', { name: 'go a' }))
    await screen.findByText('Body of story-a.')
    act(() => {
      stream.connection.emit('ContentRetracted', retractedFrame(a))
      stream.frames.tick()
    })
    await screen.findByRole('heading', { level: 1, name: 'This story is no longer available' })
  } else {
    await userEvent.click(screen.getByRole('button', { name: 'go b' }))
    await screen.findByText('Body of story-b.')
    act(() => {
      stream.connection.emit('ContentRetracted', retractedFrame(a))
      stream.frames.tick()
    })
  }

  // A is gone from the server's list; the next list read is held.
  w.lists['newsline-7'] = read === 'rejects' ? 'error' : [summaryOf(b), summaryOf(c)]
  let release!: () => void
  w.listGate = new Promise<void>(resolve => { release = resolve })
  const rec = record(container)
  await userEvent.click(screen.getByRole('button', { name: 'go page' }))

  // The held read: only the CACHE could be showing anything about A (or B, C): nothing is.
  await screen.findByTestId('news-loading')
  expect(container.textContent).not.toContain(a.headline)
  expect(container.textContent).not.toContain(A_DEK)
  expect(container.textContent).not.toContain(b.headline)
  expect(document.title).not.toContain(a.headline)
  expect(screen.queryByRole('button', { name: /new stor/i })).toBeNull()

  await act(async () => { release() })
  if (read === 'fresh') {
    await screen.findAllByText(b.headline)
    expect(screen.queryAllByText(c.headline).length).toBeGreaterThan(0)
  } else {
    await waitFor(() => expect(screen.queryByTestId('news-loading')).toBeNull())
  }
  // Let focus, title and announcement effects settle.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  rec.stop()

  for (const text of rec.added) {
    expect(text).not.toContain(a.headline)
    expect(text).not.toContain(A_DEK)
    expect(text).not.toMatch(/new stor/i)
  }
  for (const title of rec.titles) expect(title).not.toContain(a.headline)
  for (const text of [...rec.announced, ...rec.announcedBefore]) {
    expect(text).not.toContain(a.headline)
    expect(text).not.toMatch(/new stor/i)
  }
  expect(container.textContent).not.toContain(a.headline)
  expect(container.textContent).not.toContain(A_DEK)
  expect(screen.queryByRole('button', { name: /new stor/i })).toBeNull()
  return { container, rec, a, b }
}

describe.each<[Page]>([['home'], ['section']])('returning to the %s page', page => {
  it.each<[How]>([['heard'], ['away']])(
    'retraction %s: loading, then the fresh list; A\'s headline and dek are never on screen',
    async how => {
      const { rec } = await run(page, how, 'fresh')
      // One title announcement on return (the loading title is silent).
      const expected = document.title
      const spoken = rec.announced.filter(text => text.replace(NBSP, '').trim() === expected)
      expect(spoken).toHaveLength(1)
    },
  )

  it('the held read REJECTS: an error state, never the cached rows', async () => {
    const { container } = await run(page, 'heard', 'rejects')
    expect(container.querySelector('[data-news-channel]')).not.toBeNull()
  })
})

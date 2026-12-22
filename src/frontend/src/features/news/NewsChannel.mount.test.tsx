/**
 * Story 02 (#719): the news channel mount, driven through the REAL hooks, guards and containers
 * (only the axios transport is faked: `newsMountTestUtils.tsx`). One describe per acceptance
 * criterion plus the container obligations from `article/README.md`.
 *
 * PARTLY REACHABLE (said plainly): "/news/the-scoop swaps skins" is proven with the two REAL
 * skins (Newsline 7, Courier-Ledger); The Scoop's token file is not built (story 13), so the
 * outlet is a Courier-Ledger outlet in the test. The route table's place in the conformance axe
 * sweep (story 20) is not provable here; the axe checks below run on this mount's own states.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChannelNotFound } from '@/features/channels'
import { getRegisteredChannels } from '@/features/channels/routing'
import { deferred } from '@/features/channels/data/dataTestUtils'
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
  type World,
} from './newsMountTestUtils'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

installScenarioClock()
afterEach(() => vi.restoreAllMocks())

const A = articleFor(NEWSLINE, 'story-a')
const B = articleFor(NEWSLINE, 'story-b')
const noTelemetry = () => undefined
const quiet = { useViewTelemetry: noTelemetry }

/** The outlet scope that wraps `node`, if any. */
const scopeOf = (node: Element) => node.closest('[data-skin-scope]')

describe('AC Registration', () => {
  it('registers news ONCE at /news, with a pass-through theme scope (each outlet owns its skin)', () => {
    const news = getRegisteredChannels().filter(channel => channel.id === 'news')
    expect(news).toHaveLength(1)
    expect(news[0]?.pathPrefix).toBe('/news')
    const Scope = news[0]?.themeScope
    expect(Scope).toBeDefined()
    if (Scope === undefined) return
    const { container } = render(<Scope><i data-testid="child" /></Scope>)
    expect(container.querySelector('[data-skin-scope]')).toBeNull()
    expect(screen.getByTestId('child')).toBeInTheDocument()
  })

  it('an article slugged "section" still resolves as an article (segment count)', async () => {
    const section = articleFor(NEWSLINE, 'section', { headline: 'A story called section' })
    installWorld(world({ items: { 'newsline-7/section': section } }))
    renderNews('/news/newsline-7/section', { options: quiet })
    expect(await screen.findByRole('heading', { level: 1, name: 'A story called section' }))
      .toBeInTheDocument()
  })
})

describe('AC Skin scope per subtree (D3-P1)', () => {
  it('wraps only the outlet subtree; the shell stays outside; no token bleed between outlets', async () => {
    installWorld(world({
      outlets: [NEWSLINE, LEDGER],
      items: { 'newsline-7/story-a': A, 'the-ledger/story-b': articleFor(LEDGER, 'story-b') },
    }))
    renderNews('/news/newsline-7/story-a', {
      options: quiet,
      shell: <Go to="/news/the-ledger/story-b" label="go ledger" />,
    })
    const h1 = await screen.findByRole('heading', { level: 1, name: A.headline })
    const first = scopeOf(h1)
    expect(first).toHaveAttribute('data-skin-scope', 'outlet-newsline-7')
    expect(first).toHaveAttribute('data-skin-key', 'newsline7')
    const accentA = (first as HTMLElement).style.getPropertyValue('--pulse-skin-accent')
    // The shell chrome sits OUTSIDE every outlet scope and keeps the exercise brand variable.
    expect(scopeOf(screen.getByTestId('shell'))).toBeNull()
    expect(screen.getByTestId('shell').style.getPropertyValue('--pulse-brand-primary')).toBe('#0b3d91')

    await userEvent.click(screen.getByRole('button', { name: 'go ledger' }))
    const next = await screen.findByRole('heading', { level: 1, name: 'Headline of story-b' })
    const second = scopeOf(next) as HTMLElement
    expect(second).toHaveAttribute('data-skin-scope', 'outlet-the-ledger')
    expect(second).toHaveAttribute('data-skin-key', 'courier-ledger')
    expect(second.style.getPropertyValue('--pulse-skin-accent')).not.toBe('')
    expect(second.style.getPropertyValue('--pulse-skin-accent')).not.toBe(accentA)
    // Exactly one outlet scope at a time: the old one is gone, nothing nests.
    expect(document.querySelectorAll('[data-skin-scope]')).toHaveLength(1)
    expect(screen.queryByText(A.headline)).toBeNull()
  })

  it('the outlet index gives EACH card its own scope (accent and name never cross)', async () => {
    installWorld(world({ outlets: [NEWSLINE, LEDGER] }))
    renderNews('/news')
    const list = await screen.findByRole('list', { name: 'News outlets' })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    const scopes = items.map(item => item.querySelector('[data-skin-scope]') as HTMLElement)
    expect(scopes.map(scope => scope.dataset.skinScope)).toEqual(['outlet-newsline-7', 'outlet-the-ledger'])
    expect(scopes[0]?.style.getPropertyValue('--pulse-skin-accent'))
      .not.toBe(scopes[1]?.style.getPropertyValue('--pulse-skin-accent'))
    expect(within(scopes[0] as HTMLElement).queryByText('The Courier-Ledger')).toBeNull()
    expect(scopeOf(screen.getByRole('heading', { level: 1 }))).toBeNull()
  })
})

describe('AC Permalinks (NWS-011)', () => {
  it('a permalink opened cold renders under the outlet brand; no exercise id in any request', async () => {
    const calls = installWorld(world({ items: { 'newsline-7/story-a': A } }))
    renderNews('/news/newsline-7/story-a', { options: quiet })
    const h1 = await screen.findByRole('heading', { level: 1, name: A.headline })
    expect(scopeOf(h1)).toHaveAttribute('data-skin-scope', 'outlet-newsline-7')
    expect(document.title).toBe(A.headline)
    expect(JSON.stringify(calls)).not.toContain('ex-1')
    expect(calls.map(call => call.url)).toContain('/channels/news/content/newsline-7/story-a')
  })

  it('home rows link to the server-built host-relative permalink', async () => {
    installWorld(world({ lists: { 'newsline-7': [summaryOf(A), summaryOf(B)] } }))
    renderNews('/news/newsline-7')
    const links = await screen.findAllByRole('link', { name: B.headline })
    for (const link of links) expect(link).toHaveAttribute('href', '/news/newsline-7/story-b')
  })
})

describe('AC Unknown / disabled / cross-exercise: one indistinguishable not-found', () => {
  function reference(): string {
    const { container, unmount } = render(<MemoryRouter><ChannelNotFound /></MemoryRouter>)
    const html = (container.querySelector('[data-testid="channel-not-found"]') as HTMLElement).outerHTML
    unmount()
    return normalize(html)
  }
  // Focus management may add `tabindex="-1"` to the h1; that is behaviour, not content.
  const normalize = (html: string) => html.replace(' tabindex="-1"', '')

  // The server answers all of these with the same bare 404 (draft, scheduled, other exercise,
  // unknown) or the outlets 404 (channel disabled); the client has no way to tell them apart.
  const cases: [string, string, Partial<World>][] = [
    ['unknown outlet', '/news/nope/story-a', {}],
    ['unknown article', '/news/newsline-7/missing', {}],
    ['draft / scheduled item (server 404)', '/news/newsline-7/draft-one', {}],
    ['an item from another exercise (server 404)', '/news/newsline-7/other-exercise', {}],
    ['news disabled: article path', '/news/newsline-7/story-a', { outlets: 'not-found' }],
    ['news disabled: outlet home', '/news/newsline-7', { outlets: 'not-found' }],
    ['news disabled: index', '/news', { outlets: 'not-found' }],
    ['unknown outlet home', '/news/nope', {}],
    // The outlet is not among the exercise's enabled outlets even though a read would succeed:
    // the outlet list alone decides, so the answer is still the one not-found.
    ['outlet not enabled for this exercise (article readable)', '/news/nope/story-a',
      { items: { 'nope/story-a': articleFor(NEWSLINE, 'story-a') } }],
    ['outlet not enabled for this exercise (list readable)', '/news/nope',
      { lists: { nope: [summaryOf(articleFor(NEWSLINE, 'story-a'))] } }],
    ['the content list 404s', '/news/newsline-7', {}],
    ['a section the outlet does not configure (story 16)', '/news/newsline-7/section/Sports', {}],
    ['a configured section whose content list 404s', '/news/newsline-7/section/Local', {}],
    ['too many segments', '/news/newsline-7/a/b/c', {}],
  ]

  it.each(cases)('%s renders the participant not-found, outside any outlet scope', async (_n, path, over) => {
    installWorld(world({ items: { 'newsline-7/story-a': A }, ...over }))
    const { container } = renderNews(path, { options: quiet })
    const found = await screen.findByTestId('channel-not-found')
    expect(normalize(found.outerHTML)).toBe(reference())
    expect(scopeOf(found)).toBeNull()
    expect(container.querySelectorAll('h1')).toHaveLength(1)
    expect(container.querySelector('[data-skin-scope]')).toBeNull()
  })
})

describe('AC Outlet index', () => {
  it('with several outlets: a real list of real links, one h1', async () => {
    installWorld(world({ outlets: [NEWSLINE, LEDGER] }))
    const { container } = renderNews('/news')
    const list = await screen.findByRole('list', { name: 'News outlets' })
    const links = within(list).getAllByRole('link')
    expect(links.map(link => link.getAttribute('href')))
      .toEqual(['/news/newsline-7', '/news/the-ledger'])
    expect(links[0]).toHaveTextContent('Newsline 7')
    expect(container.querySelectorAll('h1')).toHaveLength(1)
    expect(document.title).toBe('News')
  })

  it('with exactly one outlet it redirects to that outlet home', async () => {
    installWorld(world({ outlets: [LEDGER], lists: { 'the-ledger': [] } }))
    renderNews('/news')
    const h1 = await screen.findByRole('heading', { level: 1, name: 'The Courier-Ledger' })
    expect(scopeOf(h1)).toHaveAttribute('data-skin-scope', 'outlet-the-ledger')
    expect(screen.queryByRole('list', { name: 'News outlets' })).toBeNull()
  })

  it('with none it shows an in-fiction empty state', async () => {
    installWorld(world({ outlets: [] }))
    const { container } = renderNews('/news')
    const empty = await screen.findByTestId('outlet-index-empty')
    expect(empty).toHaveTextContent(/no news stories/i)
    expect(empty.textContent).not.toMatch(/exercise|enabled|disabled|admin/i)
    expect(container.querySelectorAll('h1')).toHaveLength(1)
  })
})

describe('loading and error states: never blank, always a retry', () => {
  it('shows a visible loading state while the outlet list loads', async () => {
    const gate = deferred<void>()
    installWorld(world({ gate: gate.promise, items: { 'newsline-7/story-a': A } }))
    const { container } = renderNews('/news/newsline-7/story-a', { options: quiet })
    expect(screen.getByTestId('news-loading')).toHaveTextContent('Loading')
    expect(container.querySelectorAll('h1')).toHaveLength(1)
    gate.resolve()
    expect(await screen.findByRole('heading', { level: 1, name: A.headline })).toBeInTheDocument()
  })

  it('an outlet-list failure offers a retry that recovers', async () => {
    const w = world({ outlets: 'error', items: { 'newsline-7/story-a': A } })
    installWorld(w)
    renderNews('/news/newsline-7/story-a', { options: quiet })
    const retry = await screen.findByRole('button', { name: 'Try again' })
    w.outlets = [NEWSLINE]
    await userEvent.click(retry)
    expect(await screen.findByRole('heading', { level: 1, name: A.headline })).toBeInTheDocument()
  })

  it('an article read failure shows the outlet-voiced error with a retry (not a not-found)', async () => {
    const w = world({ items: { 'newsline-7/story-a': 'error' } })
    installWorld(w)
    renderNews('/news/newsline-7/story-a', { options: quiet })
    const retry = await screen.findByRole('button', { name: 'Try again' })
    expect(screen.queryByTestId('channel-not-found')).toBeNull()
    w.items['newsline-7/story-a'] = A
    await userEvent.click(retry)
    expect(await screen.findByRole('heading', { level: 1, name: A.headline })).toBeInTheDocument()
  })

  it('a home list failure shows the outlet masthead and a retry, never an empty home', async () => {
    const w = world({ lists: { 'newsline-7': 'error' } })
    installWorld(w)
    renderNews('/news/newsline-7')
    const retry = await screen.findByRole('button', { name: 'Try again' })
    expect(screen.getByRole('heading', { level: 1, name: 'Newsline 7' })).toBeInTheDocument()
    expect(screen.queryByTestId('home-empty')).toBeNull()
    w.lists['newsline-7'] = [summaryOf(A)]
    await userEvent.click(retry)
    expect(await screen.findByRole('link', { name: A.headline })).toBeInTheDocument()
  })

  it('a home loading state is the neutral loading state, never "no stories yet"', async () => {
    const gate = deferred<void>()
    installWorld(world({ listGate: gate.promise, lists: { 'newsline-7': [summaryOf(A)] } }))
    renderNews('/news/newsline-7')
    expect(await screen.findByTestId('news-loading')).toBeInTheDocument()
    expect(document.querySelector('[data-skin-scope]')).toBeNull()
    expect(screen.queryByTestId('home-empty')).toBeNull()
    gate.resolve()
    expect(await screen.findAllByRole('link', { name: A.headline })).not.toHaveLength(0)
  })
})

describe('container obligations (article README)', () => {
  it('a slow permalink B never shows article A, and A is never viewed under B', async () => {
    const slowB = deferred<typeof B>()
    installWorld(world({ items: { 'newsline-7/story-a': A, 'newsline-7/story-b': slowB.promise } }))
    const viewed: string[] = []
    const record = (item: { id: string }) => { viewed.push(item.id) }
    const { container } = renderNews('/news/newsline-7/story-a', {
      options: { useViewTelemetry: record },
      shell: <Go to="/news/newsline-7/story-b" label="go b" />,
    })
    await screen.findByRole('heading', { level: 1, name: A.headline })
    expect(new Set(viewed)).toEqual(new Set([A.id]))
    const seenBefore = viewed.length

    await userEvent.click(screen.getByRole('button', { name: 'go b' }))
    // B is in flight: the neutral loading state, one h1, nothing of A, no new view.
    await waitFor(() => expect(screen.getByTestId('news-loading')).toBeInTheDocument())
    expect(screen.queryByText(A.headline)).toBeNull()
    expect(container.querySelectorAll('h1')).toHaveLength(1)
    expect(viewed).toHaveLength(seenBefore)

    await act(async () => { slowB.resolve(B) })
    expect(await screen.findByRole('heading', { level: 1, name: B.headline })).toBeInTheDocument()
    expect(new Set(viewed)).toEqual(new Set([A.id, B.id]))
    expect(screen.queryByText(A.headline)).toBeNull()
  })

  it('a throw from an effect cleanup during A -> B is contained: a retry, then B', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    installWorld(world({ items: { 'newsline-7/story-a': A, 'newsline-7/story-b': B } }))
    let armed = true // throw once (A's swap), so the test's own unmount stays quiet
    function useThrowingCleanup(): void {
      useEffect(() => () => {
        if (!armed) return
        armed = false
        throw new Error('cleanup boom')
      }, [])
    }
    renderNews('/news/newsline-7/story-a', {
      options: { useViewTelemetry: useThrowingCleanup },
      shell: <Go to="/news/newsline-7/story-b" label="go b" />,
    })
    await screen.findByRole('heading', { level: 1, name: A.headline })
    await userEvent.click(screen.getByRole('button', { name: 'go b' }))
    // Not a white screen: the brand error state with a retry (or B already, if React reset).
    const retry = await screen.findByRole('button', { name: 'Try again' })
    await userEvent.click(retry)
    expect(await screen.findByRole('heading', { level: 1, name: B.headline })).toBeInTheDocument()
  })

  it('retracted: the page owns the one h1 and says nothing else (XC-010)', async () => {
    const tombstone = {
      id: A.id, channelId: 'news', kind: 'article', outlet: A.outlet, slug: A.slug,
      permalink: A.permalink, state: 'retracted', retractedScenarioTime: '2026-12-02T16:00:00Z',
    } as const
    installWorld(world({ items: { 'newsline-7/story-a': tombstone } }))
    const { container } = renderNews('/news/newsline-7/story-a', { options: quiet })
    expect(await screen.findByRole('heading', { level: 1, name: 'This story is no longer available' }))
      .toBeInTheDocument()
    expect(container.querySelectorAll('h1')).toHaveLength(1)
    expect(screen.queryByTestId('channel-not-found')).toBeNull()
  })
})

describe('AC Focus, time, a11y', () => {
  it('a route change moves focus to the new h1 and announces the title politely', async () => {
    installWorld(world({
      items: { 'newsline-7/story-a': A, 'newsline-7/story-b': B },
    }))
    const { container } = renderNews('/news/newsline-7/story-a', {
      options: quiet,
      shell: <Go to="/news/newsline-7/story-b" label="go b" />,
    })
    await screen.findByRole('heading', { level: 1, name: A.headline })
    const live = container.querySelector('[data-news-channel] > [aria-live="polite"]') as HTMLElement
    expect(live).not.toBeNull()
    await waitFor(() => expect(live).toHaveTextContent(A.headline))

    screen.getByRole('button', { name: 'go b' }).focus()
    await userEvent.click(screen.getByRole('button', { name: 'go b' }))
    const h1 = await screen.findByRole('heading', { level: 1, name: B.headline })
    await waitFor(() => expect(document.activeElement).toBe(h1))
    await waitFor(() => expect(live).toHaveTextContent(B.headline))
    expect(live.textContent).not.toContain(A.headline)
    expect(document.title).toBe(B.headline)
  })

  it('does not take focus the reader has moved elsewhere while a page was loading', async () => {
    const slowB = deferred<typeof B>()
    installWorld(world({ items: { 'newsline-7/story-a': A, 'newsline-7/story-b': slowB.promise } }))
    renderNews('/news/newsline-7/story-a', {
      options: quiet,
      shell: <><Go to="/news/newsline-7/story-b" label="go b" /><button type="button">elsewhere</button></>,
    })
    await screen.findByRole('heading', { level: 1, name: A.headline })
    await userEvent.click(screen.getByRole('button', { name: 'go b' }))
    await waitFor(() => expect(screen.getByTestId('news-loading')).toBeInTheDocument())
    const elsewhere = screen.getByRole('button', { name: 'elsewhere' })
    elsewhere.focus()
    await act(async () => { slowB.resolve(B) })
    await screen.findByRole('heading', { level: 1, name: B.headline })
    expect(document.activeElement).toBe(elsewhere)
  })

  it('times come from the shared scenario formatter, never the wall clock (2031 is pinned)', async () => {
    installWorld(world({ items: { 'newsline-7/story-a': A } }))
    const { container } = renderNews('/news/newsline-7/story-a', { options: quiet })
    await screen.findByRole('heading', { level: 1, name: A.headline })
    expect(container.textContent).not.toContain('2031')
    expect(container.querySelector('time')?.getAttribute('datetime')).toBe(A.publishedScenarioTime)
  })

  const states: [string, string, Partial<World>][] = [
    ['article', '/news/newsline-7/story-a', { items: { 'newsline-7/story-a': A } }],
    ['home', '/news/newsline-7', { lists: { 'newsline-7': [summaryOf(A), summaryOf(B)] } }],
    ['index (several)', '/news', { outlets: [NEWSLINE, LEDGER] }],
    ['index (empty)', '/news', { outlets: [] }],
    ['not-found', '/news/nope', {}],
    ['outlet-list error', '/news', { outlets: 'error' }],
  ]
  it.each(states)('axe: %s has no serious or critical findings, and one h1', async (_n, path, over) => {
    installWorld(world(over))
    const { container } = renderNews(path, { options: quiet })
    await waitFor(() => expect(container.querySelector('h1')).not.toBeNull())
    await waitFor(() => expect(container.querySelector('[aria-busy="true"]')).toBeNull())
    expect(container.querySelectorAll('h1')).toHaveLength(1)
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})

describe('live stream feeding "N new stories" (NFR-002)', () => {
  it('a published frame waits as a pending count until the reader merges it', async () => {
    installWorld(world({ lists: { 'newsline-7': [summaryOf(A)] } }))
    const stream = newStream()
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    renderNews('/news/newsline-7', { options: stream.options })
    await screen.findByRole('link', { name: A.headline })

    Object.defineProperty(window, 'scrollY', { configurable: true, value: 600 })
    fireEvent.scroll(window)
    const fresh = articleFor(NEWSLINE, 'story-fresh', {
      headline: 'Fresh from the wire',
      publishedScenarioTime: '2026-12-02T16:00:00Z',
    })
    act(() => {
      stream.connection.emit('ContentPublished', summaryOf(fresh))
      stream.frames.tick()
    })
    const button = await screen.findByTestId('new-stories')
    expect(button).toHaveTextContent('1 new story')
    expect(screen.queryByText('Fresh from the wire')).toBeNull()

    await userEvent.click(button)
    expect(await screen.findByRole('link', { name: 'Fresh from the wire' })).toBeInTheDocument()
    expect(screen.queryByTestId('new-stories')).toBeNull()
    expect(scrollTo).toHaveBeenCalled()
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 })
  })
})

/**
 * Story 15 (#779) Resources shelf: one block per acceptance criterion. Mocked
 * at the axios boundary (the shared client's adapter is story 02's portal
 * mock, or a per-test `api.get` answer); session, exercise and telemetry
 * stamping sources are stubbed.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { api } from '@/core/services/api'
import { queryClient as appQueryClient } from '@/core/services/queryClient'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import type { ContentMediaDto } from '@/features/channels/contract'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { readSrcFile } from '@/test/readSource'
import { extractImportSpecifiers, FORBIDDEN_SPECIFIER_PATTERNS } from '@/test/twoWorlds'
import {
  MOCK_PORTAL_RESOURCES,
  resetPortalMockScenario,
  setPortalMockScenario,
} from '../mocks'
import { ResourcesLink } from './ResourcesLink'
import { ResourcesPage } from './ResourcesPage'
import { stripOutboundLinks } from './stripOutboundLinks'
import { resetResourceViewTelemetry } from './useResourceViewTelemetry'

const session = vi.hoisted(() => ({ current: { accountId: 'acct-15', isReadOnly: false } }))
vi.mock('@/core/auth/session', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/session')>()),
  useOptionalSession: () => session.current,
}))
vi.mock('@/core/exerciseContext', () => {
  const exercise = { exerciseId: 'ex-15', timeZone: 'America/Chicago' }
  return { useExerciseContext: () => exercise, useOptionalExerciseContext: () => exercise }
})

const [FIRST, SECOND] = MOCK_PORTAL_RESOURCES
if (!FIRST || !SECOND) throw new Error('fixtures changed')

const NOT_FOUND = Object.assign(new Error('404'), {
  isAxiosError: true,
  response: { status: 404, data: '' },
})

/** Media URLs as the server signs them: absolute (FC-9.3 exempts media). */
const SAS = 'https://pulsemedia.blob.core.windows.net/media/ex/'
const SAS_QUERY = '?sv=2026-01-01&sig=abc%2Bdef%3D'

function media(overrides: Partial<ContentMediaDto> = {}): ContentMediaDto {
  return {
    id: 'm1', kind: 'image', role: 'inline', url: `${SAS}map.png${SAS_QUERY}`, posterUrl: null,
    contentType: 'image/png', width: 800, height: 600, durationSec: null,
    alt: 'Shelter map', caption: null, ...overrides,
  }
}

const PDF: Partial<ContentMediaDto> = {
  kind: 'document', contentType: 'application/pdf', url: `${SAS}guide.pdf${SAS_QUERY}`,
  alt: 'Quick-start guide',
}

/** A date or clock time, in any shape the platform could render. */
const TIME_TEXT = /\b\d{1,2}:\d{2}\b|\b(19|20)\d{2}\b|\b\d+\s*(min|hour|day)s? ago\b/i

function renderShelf(path = '/portal/resources', client = newClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/portal/resources/*" element={<ResourcesPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** The app's own defaults (60 s `staleTime`, no focus refetch), minus the retry delay. */
function newClient() {
  const { queries } = appQueryClient.getDefaultOptions()
  return new QueryClient({ defaultOptions: { queries: { ...queries, retry: false } } })
}
const h1 = (name: string) => screen.findByRole('heading', { level: 1, name })
const views = () => getEmittedTelemetryEvents().filter(e => e.eventType === 'resource_view')

function answer(data: unknown) {
  return vi.spyOn(api, 'get').mockResolvedValue({ data })
}

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  session.current = { accountId: 'acct-15', isReadOnly: false }
  resetResourceViewTelemetry()
  resetTelemetryBuffer()
  setExerciseClock({ scenarioNow: () => new Date('2026-12-05T14:30:00.000Z') })
})

afterEach(() => {
  vi.restoreAllMocks()
  focusManager.setFocused(undefined)
  onlineManager.setOnline(true)
  resetPortalMockScenario()
  resetExerciseClock()
  resetTelemetryBuffer()
})

describe('entry points', () => {
  it.each(['hairline', 'footer'] as const)('renders the %s link only with resources', placement => {
    const { rerender, container } = render(
      <MemoryRouter><ResourcesLink hasResources placement={placement} /></MemoryRouter>,
    )
    expect(screen.getByRole('link', { name: 'Exercise materials' }))
      .toHaveAttribute('href', '/portal/resources')
    rerender(
      <MemoryRouter><ResourcesLink hasResources={false} placement={placement} /></MemoryRouter>,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('is ChannelNotFound when there is nothing visible', async () => {
    setPortalMockScenario('noResources')
    renderShelf()
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('resources-shelf')).not.toBeInTheDocument()
    expect(document.title).toBe('Page not found')
  })

  it('is ChannelNotFound when the portal is disabled (the bare 404)', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(NOT_FOUND)
    renderShelf()
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
  })
})

describe('separate look (D2-007)', () => {
  it('shows the text badge and no masthead or module styling', async () => {
    renderShelf()
    await h1('Exercise materials')
    expect(screen.getByText('EXERCISE MATERIALS')).toBeInTheDocument()
    expect(screen.queryByRole('banner')).not.toBeInTheDocument()
    expect(document.title).toBe('Exercise materials')
  })

  const SOURCES = import.meta.glob(['./**/*.{ts,tsx}', '!./**/*.test.{ts,tsx}'], {
    query: '?raw', import: 'default', eager: true,
  }) as Record<string, string>

  it.each(Object.entries(SOURCES))('%s stays out of fiction and COBRA', (_p, source) => {
    for (const specifier of extractImportSpecifiers(source)) {
      for (const pattern of FORBIDDEN_SPECIFIER_PATTERNS) expect(specifier).not.toMatch(pattern)
      expect(specifier).not.toMatch(/^@mui\/|\/skin|\/masthead|\/layout/)
    }
    // No channel registration, raw HTML or platform time.
    expect(source)
      .not.toMatch(/registerChannel\(|dangerouslySetInnerHTML|innerHTML\s*=|Scenario(Date|Time)/)
  })

  it('uses system-ui and no news serif or skin-scope class', () => {
    const css = readSrcFile('features/portal/resources/resources.module.css')
    expect(css).toMatch(/font-family: system-ui/)
    expect(css).not.toMatch(/Georgia|Merriweather|(?<!sans-)serif/)
  })
})

describe('content', () => {
  it('lists resources in order with title and summary, then opens one', async () => {
    const get = vi.spyOn(api, 'get')
    renderShelf()
    await h1('Exercise materials')
    const titles = screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent)
    expect(titles).toEqual([FIRST.title, SECOND.title])
    expect(screen.getByText(FIRST.summary ?? '')).toBeInTheDocument()

    await userEvent.setup().click(screen.getByRole('link', { name: FIRST.title }))
    await h1(FIRST.title)
    expect(screen.getByTestId('sanitized-body')).toHaveTextContent('County information line')
    expect(document.title).toBe(`${FIRST.title} - Exercise materials`)
    expect(get.mock.calls.map(c => c[0])).toEqual(['/portal/resources', `/portal/resources/${FIRST.id}`])
    expect(JSON.stringify(get.mock.calls)).not.toMatch(/exercise|ex-15/i)
  })

  it.each([
    ['a blob SAS', `${SAS}map.png${SAS_QUERY}`],
    ['the dev-media route', 'http://localhost:5080/dev-media/map.png?sig=abc'],
  ])('shows an image served from %s, URL unchanged', async (_name, url) => {
    answer({ ...FIRST, media: media({ url }) })
    renderShelf(`/portal/resources/${FIRST.id}`)
    const image = await screen.findByRole('img', { name: 'Shelter map' })
    expect(image).toHaveAttribute('src', url)
  })

  it('offers a signed PDF as a download link', async () => {
    answer({ ...FIRST, media: media(PDF) })
    renderShelf(`/portal/resources/${FIRST.id}`)
    const link = await screen.findByTestId('content-media-document')
    expect(link).toHaveAttribute('href', `${SAS}guide.pdf${SAS_QUERY}`)
    expect(link).toHaveAttribute('download', 'guide.pdf')
  })

  it.each(['javascript:alert(1)', 'https://user:pw@evil.example/map.png'])(
    'never uses the unsafe media URL %s',
    async url => {
      answer({ ...FIRST, media: media({ url }) })
      const image = renderShelf(`/portal/resources/${FIRST.id}`)
      expect(await screen.findByTestId('media-fallback')).toHaveAccessibleName('Shelter map')
      expect(image.container.querySelector('img')).toBeNull()
      image.unmount()

      answer({ ...FIRST, media: media({ ...PDF, url }) })
      renderShelf(`/portal/resources/${FIRST.id}`)
      expect(await screen.findByTestId('content-media-document-unavailable')).toBeInTheDocument()
      expect(screen.queryByTestId('content-media-document')).not.toBeInTheDocument()
    },
  )

  it('drops video', async () => {
    answer({ ...FIRST, media: media({ kind: 'video', contentType: 'video/mp4' }) })
    const { container } = renderShelf(`/portal/resources/${FIRST.id}`)
    await h1(FIRST.title)
    expect(screen.queryByTestId('content-media')).not.toBeInTheDocument()
    expect(container.querySelector('video')).toBeNull()
  })

  it('rejects the whole payload for audio, a kind the contract does not have', async () => {
    answer({ ...FIRST, media: { ...media(), kind: 'audio', contentType: 'audio/mpeg' } })
    const { container } = renderShelf(`/portal/resources/${FIRST.id}`)
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded')
    expect(container.querySelector('audio')).toBeNull()
  })

  it.each([
    ['an unknown id', '/portal/resources/3e9a7c10-0000-4000-8000-000000000000'],
    ['a deeper path', '/portal/resources/a/b'],
    ['a malformed id', '/portal/resources/..%2F..%2Fadmin'],
  ])('%s is participant not-found', async (_name, path) => {
    renderShelf(path)
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
    expect(views()).toHaveLength(0)
  })

  it('never sends a request for a malformed id', async () => {
    // Answered with a real resource, so only the client's own guard can give not-found.
    const get = answer(FIRST)
    renderShelf('/portal/resources/..%2F..%2Fadmin')
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
    expect(get).not.toHaveBeenCalled()
  })

  it('drops hidden rows a staff session is served', async () => {
    answer([{ ...FIRST, visible: false, sortOrder: 1, version: 1 }, { ...SECOND, visible: true }])
    renderShelf()
    await h1('Exercise materials')
    expect(screen.queryByText(FIRST.title)).not.toBeInTheDocument()
    expect(screen.getByText(SECOND.title)).toBeInTheDocument()
  })

  it('treats a hidden staff row opened by id as not-found', async () => {
    answer({ ...FIRST, visible: false })
    renderShelf(`/portal/resources/${FIRST.id}`)
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
  })

  it.each([
    ['list', '/portal/resources', [{ id: 'x', title: 'Leaky' }]],
    ['item', `/portal/resources/${FIRST.id}`, { id: FIRST.id, title: 'Leaky', bodyHtml: 7 }],
  ])('fails closed on a malformed %s payload', async (_name, path, data) => {
    answer(data)
    renderShelf(path)
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded')
    expect(screen.queryByText('Leaky')).not.toBeInTheDocument()
  })

  it('never shows a cached copy before the fresh read says it is still visible', async () => {
    const client = newClient()
    const first = renderShelf(`/portal/resources/${FIRST.id}`, client)
    await h1(FIRST.title)
    first.unmount()

    vi.spyOn(api, 'get').mockRejectedValue(NOT_FOUND)
    renderShelf(`/portal/resources/${FIRST.id}`, client)
    expect(screen.queryByRole('heading', { name: FIRST.title })).not.toBeInTheDocument()
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
  })
})

describe('freshness: a hidden resource does not stay shown', () => {
  /** The tab is hidden and shown again, or the connection drops and returns. */
  const comeBack = {
    'the tab is visible again': () => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    },
    'the connection returns': () => {
      onlineManager.setOnline(false)
      onlineManager.setOnline(true)
    },
  }
  const events = Object.keys(comeBack) as (keyof typeof comeBack)[]

  it.each(events)('list: drops it within the stale time when %s', async event => {
    const client = newClient()
    // Precondition: the data is still fresh, so only an 'always' refetch re-reads it.
    expect(client.getDefaultOptions().queries?.staleTime).toBe(60_000)
    renderShelf('/portal/resources', client)
    await h1('Exercise materials')
    expect(screen.getByText(FIRST.title)).toBeInTheDocument()
    answer([SECOND])
    comeBack[event]()
    await waitFor(() => expect(screen.queryByText(FIRST.title)).not.toBeInTheDocument())
    expect(screen.getByText(SECOND.title)).toBeInTheDocument()
  })

  it.each(events)('detail: becomes not-found within the stale time when %s', async event => {
    const client = newClient()
    expect(client.getDefaultOptions().queries?.staleTime).toBe(60_000)
    renderShelf(`/portal/resources/${FIRST.id}`, client)
    await h1(FIRST.title)
    vi.spyOn(api, 'get').mockRejectedValue(NOT_FOUND)
    comeBack[event]()
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
    expect(screen.queryByText(FIRST.title)).not.toBeInTheDocument()
  })
})

describe('offline', () => {
  it.each([
    ['list', '/portal/resources', 'Exercise materials'],
    ['detail', `/portal/resources/${FIRST.id}`, FIRST.title],
  ])('%s: opening offline offers a retry, shows no cached copy, then recovers', async (_n, path, title) => {
    const client = newClient()
    const first = renderShelf(path, client)
    await h1(title)
    first.unmount()

    onlineManager.setOnline(false)
    renderShelf(path, client)
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.queryByText(FIRST.title)).not.toBeInTheDocument()

    onlineManager.setOnline(true)
    // The error view shares the list's heading, so wait for the content itself.
    expect(await screen.findByText(FIRST.title)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(await h1(title)).toBeInTheDocument()
  })
})

describe('offline: the retry says why it cannot work', () => {
  const LINE = 'You appear to be offline.'

  it('says so while offline, and Try again keeps saying so', async () => {
    onlineManager.setOnline(false)
    renderShelf()
    expect(await screen.findByRole('alert')).toHaveTextContent(LINE)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.getByRole('alert')).toHaveTextContent(LINE)
  })

  it('does not say so for a failure while online, and follows the connection', async () => {
    answer({ broken: true })
    renderShelf()
    expect(await screen.findByRole('alert')).not.toHaveTextContent(LINE)
    act(() => onlineManager.setOnline(false))
    expect(screen.getByRole('alert')).toHaveTextContent(LINE)
  })
})

describe('no platform time (C-4)', () => {
  it('renders no date or time of its own on the list or a resource', async () => {
    const bare = { id: FIRST.id, title: 'Ground rules', summary: null, bodyHtml: null, media: null }
    answer([bare])
    const list = renderShelf()
    await h1('Exercise materials')
    expect(list.container.textContent).not.toMatch(TIME_TEXT)
    expect(list.container.querySelector('time')).toBeNull()
    list.unmount()

    answer(bare)
    const detail = renderShelf(`/portal/resources/${FIRST.id}`)
    await h1('Ground rules')
    expect(detail.container.textContent).not.toMatch(TIME_TEXT)
    expect(detail.container.querySelector('time')).toBeNull()
  })

  it('keeps a time the planner wrote', async () => {
    answer({ ...FIRST, bodyHtml: '<p>Lunch is at 12:00.</p>' })
    renderShelf(`/portal/resources/${FIRST.id}`)
    expect(await screen.findByText('Lunch is at 12:00.')).toBeInTheDocument()
  })
})

describe('content security (NFR-004)', () => {
  const HOSTILE = [
    '<p>Read <a href="https://evil.example/x">this site</a>, <a href="//evil.example">that</a>,',
    ' <a href="mailto:a@evil.example">mail</a>, <a href="tel:+15551234567">call</a>,',
    ' <a href="javascript:alert(1)">js</a> or <a href="/press/wire-room">the Wire Room</a>.</p>',
    '<script>window.__pwned = 1</script><img src="x" onerror="window.__pwned = 2">',
    '<iframe src="https://evil.example"></iframe>',
  ].join('')

  it('runs nothing and links nowhere off the sim', async () => {
    answer({ ...FIRST, bodyHtml: HOSTILE })
    renderShelf(`/portal/resources/${FIRST.id}`)
    const body = await screen.findByTestId('sanitized-body')
    await waitFor(() => expect(body).toHaveTextContent('this site'))
    expect(within(body).getAllByRole('link').map(a => a.getAttribute('href'))).toEqual(['/press/wire-room'])
    expect(body.querySelector('script, img, iframe, [onerror], [target]')).toBeNull()
    expect(body).toHaveTextContent('Read this site, that, mail, call, js or the Wire Room.')
    expect(body).not.toHaveTextContent('opens in new tab')
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined()
  })

  it('keeps ordinary markup through the link pass', () => {
    const html = stripOutboundLinks('<h2>Rules</h2><ul><li><strong>One</strong><br>two &amp; three</li></ul>')
    const doc = new DOMParser().parseFromString(html, 'text/html')
    expect(doc.body.querySelector('ul > li > strong')?.textContent).toBe('One')
    expect(doc.body.querySelectorAll('br')).toHaveLength(1)
    expect(doc.body.textContent).toBe('RulesOnetwo & three')
  })
})

describe('telemetry: resource_view (PC-6)', () => {
  it('emits once per session per resource', async () => {
    const first = renderShelf(`/portal/resources/${FIRST.id}`)
    await h1(FIRST.title)
    first.unmount()
    const again = renderShelf(`/portal/resources/${FIRST.id}`)
    await h1(FIRST.title)
    again.unmount()
    renderShelf(`/portal/resources/${SECOND.id}`)
    await h1(SECOND.title)

    expect(views().map(e => e.target?.entityId)).toEqual([FIRST.id, SECOND.id])
    expect(views()[0]).toMatchObject({
      exerciseId: 'ex-15',
      channel: 'portal',
      actor: { kind: 'participant', participantId: 'acct-15' },
      scenarioTime: '2026-12-05T14:30:00.000Z',
      timeZone: 'America/Chicago',
      target: { entityType: 'portal_resource', entityId: FIRST.id },
    })
  })

  it('does not count the list, and marks a shared view session-level', async () => {
    session.current = { accountId: 'shared-session', isReadOnly: true }
    renderShelf()
    await h1('Exercise materials')
    expect(views()).toHaveLength(0)
    await userEvent.setup().click(screen.getByRole('link', { name: FIRST.title }))
    await h1(FIRST.title)
    expect(views()).toHaveLength(1)
    expect(views()[0]?.actor).toEqual({ kind: 'system', sessionId: 'shared-session' })
    expect(views()[0]?.payload).toEqual({ sessionLevel: true })
  })
})

describe('mobile and accessibility (NFR-001)', () => {
  it('focuses the h1 on each view and is axe clean, list and detail', async () => {
    const { container } = renderShelf()
    expect(await h1('Exercise materials')).toHaveFocus()
    expect(screen.getAllByRole('main')).toHaveLength(1)
    expect(await seriousAxeViolations(container)).toEqual([])
    await userEvent.setup().click(screen.getByRole('link', { name: SECOND.title }))
    expect(await h1(SECOND.title)).toHaveFocus()
    expect(await seriousAxeViolations(container)).toEqual([])
    expect(Array.from(container.querySelectorAll('h1, h2, h3'), h => h.tagName)).toEqual(['H1'])
  })

  it('opens each view at the top of the page', async () => {
    renderShelf()
    await h1('Exercise materials')
    expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 0 })
    vi.mocked(window.scrollTo).mockClear()
    await userEvent.setup().click(screen.getByRole('link', { name: SECOND.title }))
    await h1(SECOND.title)
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0 })
  })

  it('focuses the not-found heading', async () => {
    setPortalMockScenario('noResources')
    renderShelf()
    expect(await h1('Page not found')).toHaveFocus()
  })

  it('pins 16 px body text, 44 px targets and one column in the stylesheet', () => {
    const css = readSrcFile('features/portal/resources/resources.module.css')
    expect(css).toMatch(/--pulse-skin-body-size: 1rem/)
    expect(css).toMatch(/\.back,\s*\.itemLink,\s*\.entryLink,\s*\.button \{[^}]*min-height: 44px/)
    expect(css).not.toMatch(/grid-template-columns|column-count|\b\d{3,}px\b/)
  })
})

describe('entry link colour under a portal skin', () => {
  it('takes the skin link token for text and focus ring, green only as the fallback', () => {
    const css = readSrcFile('features/portal/resources/resources.module.css')
    expect(css).toMatch(/\n\.entryLink \{\s*color: var\(--pulse-skin-link, #155e3b\);/)
    expect(css).toMatch(
      /\n\.entryLink:focus-visible \{\s*outline: 3px solid var\(--pulse-skin-link, #155e3b\);/,
    )
    expect(css).not.toMatch(/\.entryLink:focus-visible,/)
  })
})

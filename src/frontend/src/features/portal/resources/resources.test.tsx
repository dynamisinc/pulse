/**
 * Story 15 (#779) Resources shelf: one block per acceptance criterion. Mocked
 * at the axios boundary (the shared client's adapter is story 02's portal
 * mock, or a per-test `api.get` answer); session, exercise and telemetry
 * stamping sources are stubbed.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { api } from '@/core/services/api'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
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

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
const h1 = (name: string) => screen.findByRole('heading', { level: 1, name })
const views = () => getEmittedTelemetryEvents().filter(e => e.eventType === 'resource_view')

function answer(data: unknown) {
  return vi.spyOn(api, 'get').mockResolvedValue({ data })
}

beforeEach(() => {
  session.current = { accountId: 'acct-15', isReadOnly: false }
  resetResourceViewTelemetry()
  resetTelemetryBuffer()
  setExerciseClock({ scenarioNow: () => new Date('2026-12-05T14:30:00.000Z') })
})

afterEach(() => {
  vi.restoreAllMocks()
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
    vi.spyOn(api, 'get').mockRejectedValue(
      Object.assign(new Error('404'), { isAxiosError: true, response: { status: 404, data: '' } }),
    )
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

  it('shows an image with its alt', async () => {
    answer({
      ...FIRST,
      media: {
        id: 'm1', kind: 'image', role: 'inline', url: '/mock-media/map.png', posterUrl: null,
        contentType: 'image/png', width: 800, height: 600, durationSec: null,
        alt: 'Shelter map', caption: null,
      },
    })
    renderShelf(`/portal/resources/${FIRST.id}`)
    const image = await screen.findByRole('img', { name: 'Shelter map' })
    expect(image).toHaveAttribute('src', '/mock-media/map.png')
  })

  it('offers a PDF as a download link only, and drops an off-host media URL', async () => {
    const pdf = {
      id: 'm2', kind: 'document', role: 'inline', url: '/media/guide.pdf', posterUrl: null,
      contentType: 'application/pdf', width: null, height: null, durationSec: null,
      alt: 'Quick-start guide', caption: null,
    }
    answer({ ...FIRST, media: pdf })
    const { unmount } = renderShelf(`/portal/resources/${FIRST.id}`)
    expect(await screen.findByTestId('content-media-document')).toHaveAttribute('download')
    unmount()

    answer({ ...FIRST, media: { ...pdf, url: 'https://evil.example/x.pdf' } })
    renderShelf(`/portal/resources/${FIRST.id}`)
    await h1(FIRST.title)
    expect(screen.queryByTestId('content-media')).not.toBeInTheDocument()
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

    vi.spyOn(api, 'get').mockRejectedValue(
      Object.assign(new Error('404'), { isAxiosError: true, response: { status: 404, data: '' } }),
    )
    renderShelf(`/portal/resources/${FIRST.id}`, client)
    expect(screen.queryByRole('heading', { name: FIRST.title })).not.toBeInTheDocument()
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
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

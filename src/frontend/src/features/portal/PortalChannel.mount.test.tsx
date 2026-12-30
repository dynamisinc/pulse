/**
 * Story 17 (#781): the portal mount, driven through the REAL router, shell (chrome, alert bar,
 * nav), enablement guard, skin, masthead, layout and telemetry, composed as `App.tsx` composes
 * them. Only `GET /channel-nav-config` and `GET /portal` are answered by the test (everything
 * else, the Resources shelf's reads included, passes to the app's mock adapters) and the
 * session is supplied. The other channels are stubs; the modules are fixtures registered
 * through `registerPortalModule`.
 */
import { StrictMode, useEffect } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { runSessionResets } from '@/core/auth/sessionReset'
import { api } from '@/core/services/api'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import { telemetryEventV0Schema } from '@/core/telemetry/schema'
import { RouteFocusScope } from '@/features/app-shell'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { getRegisteredChannels, registerChannel } from '@/features/channels/routing'
import { BrandThemeProvider } from '@/features/participant-shell/BrandThemeProvider'
import { ChannelRouter } from '@/features/participant-shell/channelRouter'
import { ShellLayout } from '@/features/participant-shell/ShellLayout'
import { resetPortalViewTelemetry } from './hooks/usePortalViewTelemetry'
import { PORTAL_CHANNEL_HOME_PATHS } from './layout'
import { MOCK_PORTAL_RESOURCES, PORTAL_MODULE_SUBSETS, portalForChannels } from './mocks'
import { FIXTURE_TITLES, registerFixtureModules } from './layout/testing'
import './index'

// The real module registrations (`./modules`, orchestrator-owned) are left out: this suite drives
// the mount with fixture modules. `PortalChannel.modules.test.tsx` renders the real ones.
vi.mock('./modules', () => ({}))

const session = vi.hoisted(() => ({
  current: { accountId: 'acct-17', actingHumanId: 'human-17', isReadOnly: false },
}))

vi.mock('@/core/auth', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth')>()),
  useSession: () => session.current,
}))

type Flag = 'social' | 'portal' | 'news' | 'press' | 'weather'

const LABELS: Record<Flag, string> = {
  social: 'Social', portal: 'Portal', news: 'News', press: 'Press Room', weather: 'Weather',
}

let enabled: readonly Flag[] = []
let portalAnswer: () => Promise<unknown>
let portalRequests: unknown[][] = []
let resourceRequests: string[] = []

const answer = (data: unknown) => Promise.resolve({ data, status: 200 })

/** The server's side of the enabled set: the module list follows it (PC-3). */
function enable(...channels: Flag[]) {
  enabled = channels
  const sources = channels.filter(c => c !== 'portal') as ('social' | 'news' | 'press' | 'weather')[]
  portalAnswer = () => answer(portalForChannels(sources))
}

const realGet = api.get.bind(api)

function stubChannel(id: Exclude<Flag, 'portal'>) {
  registerChannel({
    id,
    pathPrefix: id === 'social' ? '/' : `/${id}`,
    ...(id === 'social' ? { navPath: '/home' } : {}),
    element: <Stub id={id} />,
    themeScope: ({ children }) => <>{children}</>,
  })
}

function Stub({ id }: { readonly id: string }) {
  return <section data-testid={`channel-${id}`}><h1>{id} heading</h1></section>
}

stubChannel('social')
stubChannel('news')
stubChannel('press')
stubChannel('weather')
registerFixtureModules()

// The portal page loads on demand. Compiling it inside a test's 5 s `findBy*` wait is slow on a
// loaded machine, so it is loaded here, under its own timeout, and the page renders straight away.
// `preload` never rejects: a failed load leaves the page to load on demand, as in the app.
beforeAll(async () => {
  const preload = getRegisteredChannels().find(channel => channel.id === 'portal')?.preload
  if (preload === undefined) throw new Error('The portal channel is not registered with a preload')
  await preload()
}, 60_000)

beforeEach(() => {
  session.current = { accountId: 'acct-17', actingHumanId: 'human-17', isReadOnly: false }
  enable('social', 'portal', 'news', 'press', 'weather')
  portalRequests = []
  resourceRequests = []
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  resetTelemetryBuffer()
  resetPortalViewTelemetry()
  document.title = 'Riverbend Daily'
  vi.spyOn(api, 'get').mockImplementation(((url: string, config?: unknown) => {
    if (url === '/channel-nav-config') {
      return answer({
        channels: (Object.keys(LABELS) as Flag[]).map(id => (
          { id, label: LABELS[id], icon: id, enabled: enabled.includes(id) }
        )),
        currentChannelId: 'social',
        hideWhenSingleChannel: false,
      })
    }
    if (url === '/portal') {
      portalRequests.push([url, config])
      return portalAnswer()
    }
    if (url.startsWith('/portal/resources')) resourceRequests.push(url)
    return realGet(url, config as never)
  }) as typeof api.get)
})

afterEach(() => vi.restoreAllMocks())

let go: (to: string) => void = () => {}

function Probe() {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    go = to => { void navigate(to) }
  }, [navigate])
  return <output data-testid="location">{pathname}</output>
}

function mount(path: string, { strict = false } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = (
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={client}>
        <ExerciseContextProvider>
          <RouteFocusScope focusKey="participant" label="Participant">
            <BrandThemeProvider>
              <ShellLayout><ChannelRouter /></ShellLayout>
            </BrandThemeProvider>
          </RouteFocusScope>
          <Probe />
        </ExerciseContextProvider>
      </QueryClientProvider>
    </MemoryRouter>
  )
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree)
}

const h1 = () => screen.findByRole('heading', { level: 1, name: /Fairhaven\s*Today/ })
const location = () => screen.getByTestId('location').textContent
const content = () => screen.getByTestId('pulse-shell-content-region')
const strip = () => screen.getByTestId('pulse-channel-nav-strip')
const navLinks = () => within(strip()).queryAllByRole('link', { hidden: true })
const moduleHeadings = () =>
  within(content()).queryAllByRole('heading', { level: 2 }).map(h => h.textContent)
const views = () => getEmittedTelemetryEvents().filter(e => e.eventType === 'portal_view')

describe('registration', () => {
  it('registers portal once at /portal with a pass-through theme scope', () => {
    const portal = getRegisteredChannels().filter(c => c.id === 'portal')
    expect(portal).toHaveLength(1)
    expect(portal[0]?.pathPrefix).toBe('/portal')
    const Scope = portal[0]?.themeScope
    if (Scope === undefined) throw new Error('no theme scope')
    const { container } = render(<Scope><i /></Scope>)
    expect(container.innerHTML).toBe('<i></i>')
  })

  it('pilot mode (social only): /portal is not found, Social stays the landing', async () => {
    enable('social')
    mount('/portal')
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
    expect(within(strip()).queryByRole('link', { name: 'Portal', hidden: true })).toBeNull()

    act(() => go('/'))
    expect(await screen.findByTestId('channel-social')).toBeInTheDocument()
    expect(location()).toBe('/')
    expect(portalRequests).toHaveLength(0)
    expect(views()).toHaveLength(0)
  })

  it('an unknown path under /portal is the participant not-found', async () => {
    mount('/portal/nothing-here')
    expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
    expect(portalRequests).toHaveLength(0)
  })
})

describe('landing (PRT-001)', () => {
  it.each([
    ['a participant', false],
    ['a read-only session', true],
  ])('%s lands on /portal from /', async (_name, isReadOnly) => {
    session.current = { ...session.current, isReadOnly }
    mount('/')
    await h1()
    expect(location()).toBe('/portal')
    expect(screen.queryByTestId('channel-social')).toBeNull()
  })

  it('offers no write affordance: links only', async () => {
    session.current = { ...session.current, isReadOnly: true }
    mount('/portal')
    await h1()
    const channel = content().querySelector('[data-portal-channel]') as HTMLElement
    expect(within(channel).queryAllByRole('button')).toHaveLength(0)
    expect(within(channel).queryAllByRole('textbox')).toHaveLength(0)
  })

  it('a deep link wins over the landing', async () => {
    mount('/news/newsline-7/story')
    expect(await screen.findByTestId('channel-news')).toBeInTheDocument()
    expect(location()).toBe('/news/newsline-7/story')
    expect(portalRequests).toHaveLength(0)
  })
})

describe('assembly', () => {
  it('draws masthead, then the modules in server order, inside the frame and skin', async () => {
    const dto = portalForChannels(['news', 'social', 'weather'])
    portalAnswer = () => answer({ ...dto, modules: [...dto.modules].reverse() })
    mount('/portal')
    const heading = await h1()
    const frame = screen.getByTestId('portal-world-state')
    expect(frame.closest('[data-skin-scope]')).toHaveAttribute('data-skin-scope', 'portal')
    expect(frame).toContainElement(heading)
    const main = within(frame).getByRole('main')
    expect(main).not.toContainElement(heading)
    // Server order within each region (lead: top stories; rail: the rest, reversed).
    const region = (name: string) => [...main.querySelectorAll(`[data-portal-region="${name}"] h2`)]
      .map(h => h.textContent)
    const expected = [...dto.modules].reverse().map(m => m.id).filter(id => id !== 'topStories')
    expect(region('rail')).toEqual(expected.map(id => FIXTURE_TITLES[id]))
    expect(region('lead')).toEqual([FIXTURE_TITLES.topStories])
    expect(screen.getByTestId('portal-alerts-entry')).toHaveAttribute('href', '/alerts')
  })

  it('applies the server skin overrides inside the portal only', async () => {
    mount('/portal')
    await h1()
    const scope = () => screen.getByTestId('portal-world-state').closest<HTMLElement>('[data-skin-scope]')
    const base = scope()?.style.getPropertyValue('--pulse-skin-accent')
    act(() => go('/news'))
    await screen.findByTestId('channel-news')
    portalAnswer = () => answer({
      ...portalForChannels(['news']), skinOverrides: { palette: { accent: '#5a1a78' } },
    })
    act(() => go('/portal'))
    await waitFor(() =>
      expect(scope()?.style.getPropertyValue('--pulse-skin-accent')).toBe('#5a1a78'))
    expect(base).not.toBe('#5a1a78')
    expect(screen.getByTestId('pulse-shell-root').closest('[data-skin-scope]')).toBeNull()
  })

  it('shows a skeleton in the portal skin while loading: no heading, never blank', async () => {
    portalAnswer = () => new Promise(() => {})
    mount('/portal')
    const skeleton = await screen.findByTestId('portal-loading')
    expect(skeleton).toHaveAttribute('aria-busy', 'true')
    expect(skeleton.closest('[data-skin-scope]')).toHaveAttribute('data-skin-scope', 'portal')
    expect(within(skeleton).getByRole('status')).toHaveTextContent('Loading')
    expect(within(content()).queryByRole('heading')).toBeNull()
  })

  it.each([
    ['a failed read', () => Promise.reject(new Error('boom'))],
    ['an out-of-shape body', () => answer({ masthead: { name: 'X' } })],
    ['an HTML page', () => answer('<!doctype html>')],
  ])('%s: a calm unavailable screen with a working retry', async (_name, failing) => {
    portalAnswer = failing
    const user = userEvent.setup()
    mount('/portal')
    const screenEl = await screen.findByTestId('portal-unavailable')
    const heading = within(screenEl).getByRole('heading', { level: 1, name: 'Temporarily unavailable' })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(document.title).toBe('Temporarily unavailable')
    expect(screenEl.textContent).not.toMatch(/exercise|error|server|404|500|admin/i)
    expect(document.querySelector('[class*="Mui"]')).toBeNull()
    expect(await seriousAxeViolations(content())).toEqual([])

    enable('social', 'portal', 'news')
    await user.click(within(screenEl).getByRole('button', { name: 'Try again' }))
    const ready = await h1()
    await waitFor(() => expect(ready).toHaveFocus())
  })

  it('asks with no exercise id anywhere in the request (XC-001)', async () => {
    mount('/portal')
    await h1()
    expect(portalRequests.length).toBeGreaterThan(0)
    for (const [url, config] of portalRequests) {
      expect(url).toBe('/portal')
      const { params, data, headers } = config as Record<string, unknown>
      expect([params, data, headers]).toEqual([undefined, undefined, undefined])
    }
  })
})

describe('chrome and nav (PRT-020/021)', () => {
  it('has one alert bar, above the masthead, kept across a channel switch; no second nav', async () => {
    mount('/portal')
    const heading = await h1()
    const bar = () => screen.getAllByTestId('pulse-alert-bar')
    expect(bar()).toHaveLength(1)
    expect(bar()[0]?.compareDocumentPosition(heading)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(content()).not.toContainElement(bar()[0] as HTMLElement)
    expect(content().querySelectorAll('nav, [role="navigation"]')).toHaveLength(0)
    const persistent = bar()[0]

    act(() => go('/news'))
    await screen.findByTestId('channel-news')
    expect(bar()).toEqual([persistent])
  })

  it('has no serious accessibility violations once assembled', async () => {
    const { container } = mount('/portal')
    await h1()
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  const MATRIX = PORTAL_MODULE_SUBSETS.map(subset => [subset.join(' ') || 'none', subset] as const)

  it.each(MATRIX)('enabled [%s]: nav, modules, "See all" links and routes agree', async (_n, subset) => {
    enable('portal', ...subset)
    mount('/portal')
    await h1()
    await waitFor(() => expect(navLinks()).toHaveLength(subset.length + 1))
    expect(navLinks().map(a => a.textContent).sort())
      .toEqual(['Portal', ...subset.map(id => LABELS[id])].sort())

    const expected = portalForChannels(subset).modules
    expect(moduleHeadings().sort()).toEqual(expected.map(m => FIXTURE_TITLES[m.id]).sort())
    const seeAll = within(content()).queryAllByRole('link', { name: /^See all/ })
      .map(a => a.getAttribute('href'))
    expect(seeAll.sort()).toEqual(expected.map(m => PORTAL_CHANNEL_HOME_PATHS[m.channelId]).sort())

    for (const channel of ['social', 'news', 'press', 'weather'] as const) {
      act(() => go(PORTAL_CHANNEL_HOME_PATHS[channel]))
      const testId = subset.includes(channel) ? `channel-${channel}` : 'channel-not-found'
      expect(await screen.findByTestId(testId)).toBeInTheDocument()
      // No door leads back to the portal under another channel's name.
      expect(location()).toBe(PORTAL_CHANNEL_HOME_PATHS[channel])
    }
  })
})

describe('focus and title', () => {
  it('a cold landing puts focus on the h1 and names the document after the masthead', async () => {
    mount('/')
    const heading = await h1()
    await waitFor(() => expect(heading).toHaveFocus())
    await waitFor(() => expect(document.title).toBe('Fairhaven Today'))
  })

  it('switching into the portal from the nav focuses the h1; leaving restores the title', async () => {
    const user = userEvent.setup()
    mount('/news')
    await screen.findByTestId('channel-news')
    await waitFor(() =>
      expect(within(strip()).getByRole('link', { name: 'Portal', hidden: true })).toBeInTheDocument())
    within(strip()).getByRole('link', { name: 'Portal', hidden: true }).focus()
    await user.keyboard('{Enter}')
    const heading = await h1()
    await waitFor(() => expect(heading).toHaveFocus())
    await waitFor(() => expect(document.title).toBe('Fairhaven Today'))

    act(() => go('/news'))
    await screen.findByTestId('channel-news')
    await waitFor(() => expect(document.title).toBe('Riverbend Daily'))
  })
})

describe('portal_view (XC-004, PC-6)', () => {
  it('counts nothing while loading', async () => {
    portalAnswer = () => new Promise(() => {})
    mount('/portal')
    await screen.findByTestId('portal-loading')
    expect(views()).toHaveLength(0)
  })

  it('counts nothing for an unavailable read, then exactly one once a retry shows the page', async () => {
    portalAnswer = () => Promise.reject(new Error('boom'))
    const user = userEvent.setup()
    mount('/portal')
    const unavailable = await screen.findByTestId('portal-unavailable')
    expect(views()).toHaveLength(0)

    enable('social', 'portal', 'news')
    await user.click(within(unavailable).getByRole('button', { name: 'Try again' }))
    await h1()
    await waitFor(() => expect(views()).toHaveLength(1))
  })

  it('is emitted once per session, not again on remount or StrictMode', async () => {
    mount('/portal', { strict: true })
    await h1()
    expect(views()).toHaveLength(1)
    const [event] = views()
    expect(telemetryEventV0Schema.safeParse(event).success).toBe(true)
    expect(event).toMatchObject({
      channel: 'portal',
      actor: { kind: 'participant', participantId: 'acct-17', actingHumanId: 'human-17' },
      target: { entityType: 'portal' },
      timeZone: expect.any(String),
      scenarioTime: expect.any(String),
      wallClockTime: expect.any(String),
    })
    expect(event).not.toHaveProperty('payload')
    expect(event?.target).not.toHaveProperty('entityId')

    act(() => go('/news'))
    await screen.findByTestId('channel-news')
    act(() => go('/portal'))
    await h1()
    expect(views()).toHaveLength(1)
  })

  it('counts a new session again', async () => {
    mount('/portal')
    await h1()
    act(() => go('/news'))
    await screen.findByTestId('channel-news')
    act(() => runSessionResets())
    act(() => go('/portal'))
    await h1()
    expect(views()).toHaveLength(2)
  })

  it('a read-only session is a system actor with the session identity', async () => {
    session.current = { accountId: 'ro-session', actingHumanId: 'ro-session', isReadOnly: true }
    mount('/portal')
    await h1()
    expect(views().map(e => e.actor)).toEqual([{ kind: 'system', sessionId: 'ro-session' }])
    expect(telemetryEventV0Schema.safeParse(views()[0]).success).toBe(true)
  })
})

describe('Resources shelf (story 15 mount; PRT-022, D2-007)', () => {
  const [FIRST] = MOCK_PORTAL_RESOURCES
  if (FIRST === undefined) throw new Error('fixtures changed')

  function withResources(hasResources: boolean) {
    const dto = portalForChannels(['social', 'news', 'press', 'weather'])
    portalAnswer = () => answer({ ...dto, hasResources })
  }

  beforeEach(() => withResources(true))

  const entryLinks = () => within(content()).queryAllByRole('link', { name: 'Exercise materials' })
  const shelfHeading = (name = 'Exercise materials') =>
    screen.findByRole('heading', { level: 1, name })

  /** The shelf is out of fiction: none of the portal's costume, all of the shell's frame. */
  function expectOutOfFiction() {
    const shelf = screen.getByTestId('resources-shelf')
    expect(content()).toContainElement(shelf)
    expect(shelf.closest('[data-skin-scope]')).toBeNull()
    expect(content().querySelector('[data-skin-scope]')).toBeNull()
    expect(screen.queryByTestId('portal-masthead')).toBeNull()
    expect(screen.queryByTestId('portal-world-state')).toBeNull()
    expect(screen.queryByTestId('portal-layout-grid')).toBeNull()
    expect(screen.getByTestId('pulse-compliance-chrome-top')).toBeInTheDocument()
    expect(screen.getByTestId('pulse-compliance-chrome-bottom')).toBeInTheDocument()
    expect(screen.getAllByTestId('pulse-alert-bar')).toHaveLength(1)
  }

  it('with resources: a hairline link under the modules and a footer link', async () => {
    mount('/portal')
    await h1()
    expect(entryLinks().map(a => a.getAttribute('href')))
      .toEqual(['/portal/resources', '/portal/resources'])
    const main = within(content()).getByRole('main')
    const grid = within(main).getByTestId('portal-layout-grid')
    const [hairline, footerLink] = entryLinks() as [HTMLElement, HTMLElement]
    expect(main).toContainElement(hairline)
    expect(grid).not.toContainElement(hairline)
    expect(grid.compareDocumentPosition(hairline)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    const footer = footerLink.closest('footer')
    expect(footer).not.toBeNull()
    expect(main).not.toContainElement(footer)
    expect(screen.getByTestId('portal-world-state')).toContainElement(footer)
    expect(await seriousAxeViolations(content())).toEqual([])
    expect(resourceRequests).toHaveLength(0)
  })

  it('without resources: neither link and no empty footer', async () => {
    withResources(false)
    mount('/portal')
    await h1()
    expect(entryLinks()).toHaveLength(0)
    expect(content().querySelector('a[href^="/portal/resources"]')).toBeNull()
    expect(content().querySelector('footer')).toBeNull()
  })

  it.each([0, 1])('following entry link %i opens the shelf: focus, title, no costume', async index => {
    const user = userEvent.setup()
    mount('/portal')
    await h1()
    await user.click(entryLinks()[index] as HTMLElement)
    const heading = await shelfHeading()
    expect(location()).toBe('/portal/resources')
    await waitFor(() => expect(heading).toHaveFocus())
    await waitFor(() => expect(document.title).toBe('Exercise materials'))
    expectOutOfFiction()
    expect(within(strip()).queryByRole('link', { name: /materials/i, hidden: true })).toBeNull()
  })

  it('goes shelf > resource > shelf > portal, moving focus and title each time', async () => {
    const user = userEvent.setup()
    mount('/portal')
    await h1()
    await user.click(entryLinks()[0] as HTMLElement)
    await shelfHeading()

    await user.click(screen.getByRole('link', { name: FIRST.title }))
    const opened = await shelfHeading(FIRST.title)
    expect(location()).toBe(`/portal/resources/${FIRST.id}`)
    await waitFor(() => expect(opened).toHaveFocus())
    await waitFor(() => expect(document.title).toBe(`${FIRST.title} - Exercise materials`))

    await user.click(screen.getByRole('link', { name: 'All materials' }))
    const list = await shelfHeading()
    await waitFor(() => expect(list).toHaveFocus())
    await waitFor(() => expect(document.title).toBe('Exercise materials'))

    await user.click(screen.getByRole('link', { name: 'Back to the news page' }))
    const home = await h1()
    await waitFor(() => expect(home).toHaveFocus())
    await waitFor(() => expect(document.title).toBe('Fairhaven Today'))

    act(() => go('/news'))
    await screen.findByTestId('channel-news')
    await waitFor(() => expect(document.title).toBe('Riverbend Daily'))
  })

  it('a cold deep load of the shelf: no portal read, no portal_view', async () => {
    mount('/portal/resources')
    const heading = await shelfHeading()
    await waitFor(() => expect(heading).toHaveFocus())
    await waitFor(() => expect(document.title).toBe('Exercise materials'))
    expect(location()).toBe('/portal/resources')
    expectOutOfFiction()
    expect(await seriousAxeViolations(content())).toEqual([])
    expect(resourceRequests).toContain('/portal/resources')
    expect(portalRequests).toHaveLength(0)
    expect(views()).toHaveLength(0)
  })

  it('a cold deep load of one resource opens it', async () => {
    mount(`/portal/resources/${FIRST.id}`)
    const heading = await shelfHeading(FIRST.title)
    await waitFor(() => expect(heading).toHaveFocus())
    expect(resourceRequests).toContain(`/portal/resources/${FIRST.id}`)
    expectOutOfFiction()
  })

  it('dark skin override: both entry links sit under the skin link colour', async () => {
    const dto = portalForChannels(['news'])
    portalAnswer = () => answer({
      ...dto,
      hasResources: true,
      skinOverrides: {
        palette: {
          bg: '#14171f', surface: '#1e222c', text: '#ffffff', link: '#9ecbff',
          accent: '#9ecbff', rule: '#8a93a6', breaking: '#ff8a80',
        },
      },
    })
    mount('/portal')
    await h1()
    expect(entryLinks()).toHaveLength(2)
    for (const link of entryLinks()) {
      // jsdom applies no CSS module: the stylesheet side is pinned in `resources.test.tsx`.
      expect(link.className).toContain('entryLink')
      const scope = link.closest<HTMLElement>('[data-skin-scope]')
      expect(scope?.style.getPropertyValue('--pulse-skin-link')).toBe('#9ecbff')
    }
  })

  it('home > shelf > home counts one portal_view', async () => {
    const user = userEvent.setup()
    mount('/portal')
    await h1()
    await waitFor(() => expect(views()).toHaveLength(1))
    await user.click(entryLinks()[0] as HTMLElement)
    await shelfHeading()
    await user.click(screen.getByRole('link', { name: 'Back to the news page' }))
    await h1()
    expect(views()).toHaveLength(1)
  })

  it('an unknown resource id is the shelf not-found, outside the skin', async () => {
    mount('/portal/resources/no-such-resource')
    const notFound = await screen.findByTestId('channel-not-found')
    expect(resourceRequests).toContain('/portal/resources/no-such-resource')
    expect(notFound.closest('[data-skin-scope]')).toBeNull()
    expect(screen.queryByTestId('portal-masthead')).toBeNull()
    expect(screen.queryByTestId('portal-world-state')).toBeNull()
    expect(portalRequests).toHaveLength(0)
  })

  it('/portal/ with a trailing slash is the home page', async () => {
    mount('/portal/')
    await h1()
    expect(screen.queryByTestId('channel-not-found')).toBeNull()
  })

  it.each(['/portal/nope', '/portal/resourcesx', '/portal/nope/resources'])(
    '%s is still ChannelNotFound',
    async path => {
      mount(path)
      expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
      expect(screen.queryByTestId('resources-shelf')).toBeNull()
      expect(resourceRequests).toHaveLength(0)
    },
  )

  it.each(['/portal/resources', `/portal/resources/${FIRST.id}`])(
    'with the portal disabled, %s is not found and nothing is read',
    async path => {
      enable('social')
      mount(path)
      expect(await screen.findByTestId('channel-not-found')).toBeInTheDocument()
      expect(screen.queryByTestId('resources-shelf')).toBeNull()
      expect(resourceRequests).toHaveLength(0)
    },
  )
})

/**
 * features/staffShell/components/PreviewAsParticipant.portal.test.tsx
 * ---------------------------------------------------------------------------
 * Exercise-portal story 24 (COR-041): the REAL portal inside the staff preview.
 * Nothing about the portal is mocked: this renders the stage inside the real
 * COBRA `StaffShellFrame`, under the real exercise, session and query providers,
 * on a staff route of a REAL `createBrowserRouter` (as `App.tsx` mounts it), so
 * "the preview moved" and "the staff page moved" can be told apart. Only the
 * channel flags, the alert set, the news list and the realtime hub are answered
 * by the test.
 */
import { useLayoutEffect } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createBrowserRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi, beforeAll } from 'vitest'
import { SessionProvider } from '@/core/auth'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { api } from '@/core/services/api'
// Channels are registered by `App.tsx`; the portal shows a module only for a registered one.
import '@/features/social/registerSocialChannel'
import '@/features/news'
import '@/features/weather'
import {
  buildAndEmit,
  getEmittedTelemetryEvents,
  resetTelemetryBuffer,
} from '@/core/telemetry'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import {
  MOCK_PORTAL_RESOURCES,
  resetPortalMockScenario,
  setPortalMockScenario,
} from '@/features/portal/mocks'
import { resetPortalViewTelemetry } from '@/features/portal/hooks/usePortalViewTelemetry'
import { PreviewProvider, usePreview, type PreviewChannel } from '../previewContext'
import { StaffShellFrame } from '../StaffShellFrame'
import { PREVIEW_REGION_LABEL, PreviewAsParticipant } from './PreviewAsParticipant'

const STAFF_PATH = '/staff/console'
const SCENARIO_NOW = new Date('2033-09-04T14:30:00.000Z')

const offered = vi.hoisted(() => ({ portal: true, press: false }))
vi.mock('@/core/config/offeredFeatures', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/config/offeredFeatures')>()
  return {
    ...actual,
    isChannelOffered: (id: string) =>
      id === 'portal' ? offered.portal : id !== 'press' || offered.press,
  }
})

const hub = vi.hoisted(() => ({ current: undefined as unknown }))
vi.mock('@/core/realtime/connection', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/realtime/connection')>()
  const { createFakeConnection } =
    await import('@/features/participant-shell/components/AlertBar/liveAlertsTestUtils')
  const fake = createFakeConnection()
  hub.current = fake
  return { ...actual, realtimeConnection: fake }
})
// Live alerts (the hub drives updates); every other source keeps its mock.
vi.mock('@/features/participant-shell/components/AlertBar/alertsSource', async importOriginal => ({
  ...(await importOriginal<
    typeof import('@/features/participant-shell/components/AlertBar/alertsSource')
  >()),
  USE_MOCK_ALERTS: false,
}))

const ALERT = {
  id: 'alert-1',
  severity: 'emergency',
  message: 'Tornado warning for the north county',
  scenarioTime: '2033-09-04T14:20:00.000Z',
}

let portalOn = true
let disabled: string[] = []
let navPending = false
let alerts: unknown[] = []
let gets: Array<{ url: string; config: unknown }> = []
let portalFails = false

const answer = (data: unknown) => Promise.resolve({ data, status: 200 })
const realGet = api.get.bind(api)
let writes: Array<ReturnType<typeof vi.spyOn>>
let pushState: ReturnType<typeof vi.spyOn>
let replaceState: ReturnType<typeof vi.spyOn>
let open: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  offered.portal = true
  offered.press = false
  portalOn = true
  disabled = []
  navPending = false
  portalFails = false
  alerts = []
  gets = []
  resetTelemetryBuffer()
  resetPortalViewTelemetry()
  setPortalMockScenario('incidentDay')
  writes = [
    vi.spyOn(api, 'post'),
    vi.spyOn(api, 'put'),
    vi.spyOn(api, 'patch'),
    vi.spyOn(api, 'delete'),
  ]
  vi.spyOn(api, 'get').mockImplementation(((url: string, config?: unknown) => {
    gets.push({ url, config })
    if (url === '/channel-nav-config') {
      if (navPending) return new Promise(() => {})
      return answer({
        channels: ['social', 'portal', 'news', 'weather'].map(id => ({
          id, label: id, icon: id,
          enabled: (id !== 'portal' || portalOn) && !disabled.includes(id),
        })),
        currentChannelId: 'social',
        hideWhenSingleChannel: false,
      })
    }
    if (url === '/alerts') return answer({ alerts })
    if (url === '/portal' && portalFails) return Promise.reject(new Error('down'))
    return realGet(url, config as never)
  }) as typeof api.get)
})

let router: ReturnType<typeof createBrowserRouter> | undefined

afterEach(() => {
  router?.dispose()
  resetExerciseClock()
  resetPortalMockScenario()
  vi.restoreAllMocks()
})

/** The header toggle's stand-in, outside the frame so the work area never remounts it. */
function Opener() {
  const { toggle } = usePreview()
  useLayoutEffect(() => {
    toggle()
  }, [toggle])
  return null
}

function HeaderButton() {
  const { toggle } = usePreview()
  return <button type="button" onClick={toggle}>Preview as participant</button>
}

function Stage({ channel }: { readonly channel?: PreviewChannel }) {
  const { active } = usePreview()
  return active ? <PreviewAsParticipant defaultChannel={channel} /> : null
}

function mount(channel: PreviewChannel | undefined, { auto = true } = {}) {
  setExerciseClock({ scenarioNow: () => SCENARIO_NOW })
  window.history.replaceState(null, '', STAFF_PATH)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  router = createBrowserRouter([{
    path: '/staff/*',
    element: (
      <ExerciseContextProvider>
        <SessionProvider>
          <PreviewProvider>
            {auto && <Opener />}
            <StaffShellFrame header={<HeaderButton />}>
              <Stage channel={channel} />
            </StaffShellFrame>
          </PreviewProvider>
        </SessionProvider>
      </ExerciseContextProvider>
    ),
  }])
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  // Watch only after the router's own first write.
  pushState = vi.spyOn(window.history, 'pushState')
  replaceState = vi.spyOn(window.history, 'replaceState')
  open = vi.spyOn(window, 'open')
  return view
}

const frame = () => screen.getByTestId('preview-frame')
const inFrame = () => within(frame())
const portalReady = () => screen.findByTestId('portal-masthead', {}, { timeout: 5000 })

function expectStaffPageUnmoved() {
  expect(window.location.pathname).toBe(STAFF_PATH)
  expect(pushState).not.toHaveBeenCalled()
  expect(replaceState).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
}

const resourcesLink = () =>
  inFrame().getAllByRole('link').find(a => a.getAttribute('href') === '/portal/resources')

// The host loads the portal on demand. Fetch it once up front, so a busy full run does not
// spend a test's timeout transforming it.
beforeAll(async () => {
  await import('@/features/portal/PortalChannel')
}, 60_000)

describe('launch and pick', () => {
  it('opens on the portal and switches to Social, keeping the stage and Exit', async () => {
    const user = userEvent.setup()
    mount('portal')
    await portalReady()
    const group = screen.getByRole('radiogroup', { name: 'Start on' })
    expect(within(group).getByRole('radio', { name: 'Portal' })).toBeChecked()
    expect(screen.queryByTestId('social-channel')).not.toBeInTheDocument()
    const stage = screen.getByTestId('preview-stage')

    await user.click(within(group).getByRole('radio', { name: 'Social' }))
    expect(await screen.findByTestId('social-channel')).toBeInTheDocument()
    expect(screen.queryByTestId('portal-masthead')).not.toBeInTheDocument()
    expect(screen.getByTestId('preview-stage')).toBe(stage)
    expect(screen.getByTestId('preview-exit')).toBeInTheDocument()
  })

  it('opens on Social when asked, and the choice is keyboard operable', async () => {
    const user = userEvent.setup()
    mount('social')
    await screen.findByTestId('social-channel')
    screen.getByRole('radio', { name: 'Social' }).focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('radio', { name: 'Portal' })).toBeChecked()
    await portalReady()
  })

  it('shows no choice, only Social, without a default channel (evaluator)', async () => {
    mount(undefined)
    await screen.findByTestId('social-channel')
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
  })

  it('shows no choice and Social when this deployment does not offer Portal', async () => {
    offered.portal = false
    mount('portal')
    await screen.findByTestId('social-channel')
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
    expect(screen.queryByTestId('portal-masthead')).not.toBeInTheDocument()
  })
})

describe('the real portal, two worlds', () => {
  it('mounts the registered modules and Resources in the portal skin, with no staff UI', async () => {
    mount('portal')
    await portalReady()
    expect(frame().querySelector('[data-portal-channel]')).not.toBeNull()
    expect(await inFrame().findAllByRole('heading', { level: 2 })).not.toHaveLength(0)
    expect(resourcesLink()).toBeDefined()
    expect(frame().querySelector('[class*="Mui"]')).toBeNull()
    expect(document.querySelector('[data-testid="preview-bar"]')?.innerHTML)
      .not.toMatch(/--(pc|pulse)-/)
    expect(screen.getAllByRole('main')).toHaveLength(1)
  })

  it('shows scenario time only (COR-053)', async () => {
    mount('portal')
    await portalReady()
    expect(screen.getByTestId('portal-masthead')).toHaveTextContent('2033')
    expect(screen.getByTestId('portal-masthead')).not.toHaveTextContent(
      String(new Date().getFullYear()),
    )
  })
})

describe('channel off and failures', () => {
  it('says participants cannot open it, and renders the portal below', async () => {
    portalOn = false
    mount('portal')
    await portalReady()
    const notice = await screen.findByTestId('preview-portal-off')
    // Where participants do read the stories it lists (#1116).
    expect(notice).toHaveTextContent(
      'Portal is off for this exercise: participants cannot open it. '
      + 'They can open: Social, News, Weather',
    )
    expect(notice.querySelector('svg')).not.toBeNull()
  })

  it('shows no notice while enablement is loading, or when Portal is on', async () => {
    navPending = true
    const first = mount('portal')
    await portalReady()
    expect(screen.queryByTestId('preview-portal-off')).not.toBeInTheDocument()
    first.unmount()
    navPending = false
    mount('portal')
    await portalReady()
    await waitFor(() => expect(gets.some(g => g.url === '/channel-nav-config')).toBe(true))
    expect(screen.queryByTestId('preview-portal-off')).not.toBeInTheDocument()
  })

  it('shows no Portal notice while Social is chosen', async () => {
    portalOn = false
    mount('social')
    await screen.findByTestId('social-channel')
    expect(screen.queryByTestId('preview-portal-off')).not.toBeInTheDocument()
  })

  it('shows the portal unavailable state with Retry when the read fails', async () => {
    const user = userEvent.setup()
    portalFails = true
    mount('portal')
    const unavailable = await screen.findByTestId('portal-unavailable', {}, { timeout: 5000 })
    portalFails = false
    await user.click(within(unavailable).getByRole('button'))
    await portalReady()
  })
})

describe('links stay in the preview', () => {
  it('opens Resources and a resource in the stage, at the top, with a working Back', async () => {
    const user = userEvent.setup()
    mount('portal')
    await portalReady()
    const stage = screen.getByTestId('preview-stage')
    stage.scrollTop = 400

    await user.click(resourcesLink() as HTMLElement)
    const title = MOCK_PORTAL_RESOURCES[0]?.title ?? ''
    await user.click(await inFrame().findByRole('link', { name: new RegExp(title) }))
    expect(await inFrame().findByRole('heading', { level: 1, name: title })).toBeInTheDocument()
    expect(stage.scrollTop).toBe(0)

    await user.click(inFrame().getByRole('link', { name: /All materials/ }))
    await user.click(await inFrame().findByRole('link', { name: /Back to the news page/ }))
    await portalReady()
    expectStaffPageUnmoved()
  })

  it('refuses the alerts history, says so politely, and re-announces a repeat', async () => {
    const user = userEvent.setup()
    mount('portal')
    await portalReady()
    const status = screen.getByTestId('preview-refused')
    expect(status).toHaveAttribute('role', 'status')
    expect(status).toHaveTextContent('')

    const entry = () => within(screen.getByTestId('portal-masthead')).getByRole('link')
    await user.click(entry())
    expect(status).toHaveTextContent("Preview doesn't open alerts history links")
    const first = status.textContent
    await user.click(entry())
    expect(status.textContent).not.toBe(first)
    expect(screen.getByTestId('portal-masthead')).toBeInTheDocument()
    expectStaffPageUnmoved()
  })

  it('does not let a modified or middle click open a tab', async () => {
    mount('portal')
    await portalReady()
    const entry = within(screen.getByTestId('portal-masthead')).getByRole('link')
    expect(fireEvent.click(entry, { ctrlKey: true })).toBe(false)
    const middle = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
    expect(fireEvent(entry, middle)).toBe(false)
    expectStaffPageUnmoved()
  })
})

const found = async (selector: string) => waitFor(() => {
  const node = frame().querySelector<HTMLElement>(selector)
  expect(node).not.toBeNull()
  return node as HTMLElement
}, { timeout: 5000 })

const NEWS_LINK = '[data-preview-router] [data-portal-channel] a[href^="/news/"]'
const POST_LINK = '[data-testid="social-excerpt"] [data-testid="post-open-target"]'
const backButton = () => screen.getByTestId('preview-back')

describe('links to other channels are followed inside the preview', () => {
  it('opens News, focuses its heading, and Back returns to the portal', async () => {
    const user = userEvent.setup()
    mount('portal')
    await portalReady()
    const stage = screen.getByTestId('preview-stage')
    expect(screen.queryByTestId('preview-back')).not.toBeInTheDocument()
    stage.scrollTop = 300

    await user.click(await found(NEWS_LINK))
    await found('[data-news-channel] h1')
    await waitFor(() => expect(document.activeElement?.tagName).toBe('H1'))
    expect(stage.scrollTop).toBe(0)
    expect(screen.queryByTestId('portal-masthead')).not.toBeInTheDocument()
    expect(screen.queryByTestId('preview-blocked')).not.toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Portal' })).toBeChecked()
    expect(screen.getByTestId('preview-exit')).toBeInTheDocument()

    await user.click(backButton())
    await portalReady()
    expectStaffPageUnmoved()
  })

  it('opens a Social post, and Social links keep working in memory', async () => {
    const user = userEvent.setup()
    mount('portal')
    await portalReady()
    fireEvent.click(await found(POST_LINK))
    await screen.findByTestId('social-channel', {}, { timeout: 5000 })
    await user.click(within(frame()).getAllByRole('link', { name: /Home/ })[0] as HTMLElement)
    expect(await within(frame()).findAllByTestId('post-card')).not.toHaveLength(0)
    await user.click(backButton())
    await user.click(backButton())
    await portalReady()
    expectStaffPageUnmoved()
  })

  it('opens Weather from the alert bar link', async () => {
    alerts = [{ ...ALERT, href: '/weather' }]
    const user = userEvent.setup()
    mount('portal')
    await portalReady()
    await user.click(await within(screen.getByTestId('pulse-alert-bar')).findByRole('link'))
    await found('[data-weather-channel]')
    expectStaffPageUnmoved()
  })

  it.each([
    ['news', '/news', 'News is off for this exercise: participants cannot open it'],
    ['social', '/home', 'Social is off for this exercise: participants cannot open it'],
  ])('shows the notice instead of %s when it is off', async (channel, href, message) => {
    disabled = [channel]
    alerts = [{ ...ALERT, href }]
    const user = userEvent.setup()
    mount('portal')
    await portalReady()
    await user.click(await within(screen.getByTestId('pulse-alert-bar')).findByRole('link'))
    expect(await screen.findByTestId('preview-blocked')).toHaveTextContent(message)
    // Announced too: the note alone is silent.
    expect(screen.getByTestId('preview-refused')).toHaveTextContent(message)
    expect(frame().querySelector('[data-news-channel]')).toBeNull()
    expect(screen.queryByTestId('social-channel')).not.toBeInTheDocument()
    expect(within(frame()).getAllByRole('heading').length).toBeGreaterThan(0)
    expect(backButton()).toBeInTheDocument()
  })

  it('shows the notice instead of Press while this deployment hides it', async () => {
    alerts = [{ ...ALERT, href: '/press' }]
    const user = userEvent.setup()
    mount('portal')
    await portalReady()
    await user.click(await within(screen.getByTestId('pulse-alert-bar')).findByRole('link'))
    expect(await screen.findByTestId('preview-blocked')).toHaveTextContent(
      'Press is not available in this deployment: participants cannot open it',
    )
    expect(frame().querySelector('[data-press-channel]')).toBeNull()
  })

  it('never opens the Press composer, even where Press is offered', async () => {
    offered.press = true
    alerts = [{ ...ALERT, href: '/press/compose' }]
    const user = userEvent.setup()
    mount('portal')
    await portalReady()
    await user.click(await within(screen.getByTestId('pulse-alert-bar')).findByRole('link'))
    expect(screen.getByTestId('preview-refused')).toHaveTextContent(
      "Preview doesn't open Press links",
    )
    expect(screen.getByTestId('portal-masthead')).toBeInTheDocument()
  })

  it('records nothing for a News article read and left by Exit (content_dwell)', async () => {
    const user = userEvent.setup()
    mount('portal')
    await portalReady()
    await user.click(await found(NEWS_LINK))
    await found('[data-news-channel] article h1')
    // Ten seconds of reading: a dwell is only reported after at least one.
    const now = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => now() + 10_000)
    await user.click(screen.getByTestId('preview-exit'))
    expect(getEmittedTelemetryEvents()).toEqual([])
    for (const spy of writes) expect(spy).not.toHaveBeenCalled()

    // And the mute is gone with the preview.
    buildAndEmit({
      eventType: 'article_view',
      exerciseId: 'ex-mock-0001',
      actor: { kind: 'system', sessionId: 'staff' },
      wallClockTime: '2026-07-16T19:45:00.000Z',
      scenarioTime: SCENARIO_NOW.toISOString(),
      timeZone: 'UTC',
      channel: 'news',
      target: { entityType: 'content_item', entityId: 'x' },
    })
    expect(getEmittedTelemetryEvents()).toHaveLength(1)
  })

  it('never lists a hidden resource, and shows not-found for another exercise\'s id', async () => {
    const user = userEvent.setup()
    const theirs = { id: 'other-exercise-id', title: 'Listed only', summary: null, bodyHtml: null, media: null }
    const hidden = { ...theirs, id: 'hidden-id', title: 'Hidden material', visible: false }
    const previous = vi.mocked(api.get).getMockImplementation()
    vi.mocked(api.get).mockImplementation(((url: string, config?: unknown) => {
      if (url === '/portal/resources') return answer([theirs, hidden])
      if (url === `/portal/resources/${theirs.id}`) {
        return Promise.reject(Object.assign(new Error('404'), {
          isAxiosError: true, response: { status: 404, data: null },
        }))
      }
      return previous?.(url, config as never)
    }) as typeof api.get)
    mount('portal')
    await portalReady()
    await user.click(resourcesLink() as HTMLElement)
    await inFrame().findByRole('link', { name: /Listed only/ })
    expect(frame()).not.toHaveTextContent('Hidden material')
    await user.click(inFrame().getByRole('link', { name: /Listed only/ }))
    await waitFor(() => expect(inFrame().queryByRole('link', { name: /Listed only/ })).toBeNull())
    expect(inFrame().getByRole('heading', { level: 1 })).toHaveTextContent(/not|found|available/i)
    expectStaffPageUnmoved()
  })
})

describe('shared alert bar (PRT-010)', () => {
  it('takes no space with no alerts', async () => {
    mount('portal')
    await portalReady()
    expect(screen.getAllByTestId('pulse-alert-bar')).toHaveLength(1)
    expect(screen.getByTestId('pulse-alert-bar')).toHaveAttribute('data-alert-treatment', 'none')
  })

  it.each(['portal', 'social'] as const)('shows exactly one bar above %s', async channel => {
    alerts = [ALERT]
    mount(channel)
    expect(await screen.findByText(ALERT.message, { selector: 'span' })).toBeInTheDocument()
    expect(screen.getAllByTestId('pulse-alert-bar')).toHaveLength(1)
    const slot = screen.getByTestId('preview-alert-slot')
    expect(slot).toContainElement(screen.getByTestId('pulse-alert-bar'))
    expect(frame()).toContainElement(slot)
    expect(slot.style.position).toBe('sticky')
    expect(slot.style.transform).not.toBe('')
    expect(slot.style.height).toContain('--pulse-alert-height')
  })

  it('agrees with the portal, and both follow a change of the alert set', async () => {
    mount('portal')
    await portalReady()
    const state = () => screen.getByTestId('portal-world-state').dataset.worldState
    const calm = state()
    expect(screen.getByTestId('portal-masthead')).not.toHaveTextContent('Alerts (1)')

    const fake = hub.current as { emit: (name: string, payload: unknown) => void }
    await act(async () => {
      fake.emit('AlertsChanged', { alerts: [ALERT] })
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.getByTestId('portal-masthead'))
      .toHaveTextContent('Alerts (1)'))
    expect(screen.getByTestId('pulse-alert-bar')).toHaveAttribute(
      'data-alert-treatment', 'band',
    )
    expect(state()).not.toBe(calm)
  })
})

describe('read-only, no participant telemetry (XC-004)', () => {
  it('writes nothing and emits no portal event under any actor, but keeps staff records', async () => {
    const user = userEvent.setup()
    alerts = [ALERT]
    mount('portal')
    await portalReady()
    await user.click(resourcesLink() as HTMLElement)
    const title = MOCK_PORTAL_RESOURCES[0]?.title ?? ''
    await user.click(await inFrame().findByRole('link', { name: new RegExp(title) }))
    await inFrame().findByRole('heading', { level: 1, name: title })
    await user.click(inFrame().getByRole('link', { name: /All materials/ }))
    await user.click(await inFrame().findByRole('link', { name: /Back to the news page/ }))
    await portalReady()
    await user.click(await found(NEWS_LINK))
    await found('[data-news-channel] article h1')
    await user.click(within(screen.getByTestId('pulse-alert-bar')).getByRole('link'))

    buildAndEmit({
      eventType: 'steering_action',
      exerciseId: 'ex-mock-0001',
      actor: { kind: 'system', actingHumanId: 'human-controller-01', role: 'controller' },
      wallClockTime: '2026-07-16T19:45:00.000Z',
      target: { entityType: 'post', entityId: 'post-9' },
      scenarioTime: SCENARIO_NOW.toISOString(),
      timeZone: 'UTC',
      channel: 'social',
      payload: {},
    })

    const types = getEmittedTelemetryEvents().map(e => e.eventType)
    expect(types).toEqual(['steering_action'])
    const [post, ...rest] = writes
    // The one POST is the staff record going to the sink.
    expect(post).toHaveBeenCalledTimes(1)
    for (const spy of rest) expect(spy).not.toHaveBeenCalled()
  })
})

describe('isolation (XC-001, XC-002)', () => {
  it('sends no exercise id on any read', async () => {
    mount('portal')
    await portalReady()
    await waitFor(() => expect(gets.length).toBeGreaterThan(3))
    const sent = JSON.stringify(gets.map(g => ({
      url: g.url,
      params: (g.config as { params?: unknown } | undefined)?.params,
    })))
    expect(sent).not.toMatch(/ex-mock|exerciseId/i)
  })
})

describe('focus and a11y (NFR-001)', () => {
  it('moves focus into the named region and returns it to the button on Exit', async () => {
    const user = userEvent.setup()
    mount('portal', { auto: false })
    const button = await screen.findByRole('button', { name: 'Preview as participant' })
    await user.click(button)
    const region = screen.getByRole('region', { name: PREVIEW_REGION_LABEL })
    expect(region.contains(document.activeElement)).toBe(true)
    await portalReady()
    expect(region.contains(document.activeElement)).toBe(true)

    await user.click(screen.getByTestId('preview-exit'))
    expect(button).toHaveFocus()
    expect(screen.queryByTestId('preview-as-participant')).not.toBeInTheDocument()
  })

  it('is axe clean on the portal', async () => {
    alerts = [ALERT]
    portalOn = false
    const { container } = mount('portal')
    await portalReady()
    await screen.findByTestId('preview-portal-off')
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})

describe("the participants' channel menu (#1116)", () => {
  it('lists the channels that are on, and opens News with Portal off', async () => {
    portalOn = false
    const user = userEvent.setup()
    mount('social')
    await screen.findByTestId('social-channel')
    const menu = within(screen.getByTestId('pulse-channel-nav-tabs'))
    const news = await menu.findByRole('link', { name: 'news' })
    expect(menu.queryByRole('link', { name: 'portal' })).toBeNull()

    await user.click(news)

    await waitFor(() => expect(screen.queryByTestId('social-channel')).not.toBeInTheDocument())
    expect(menu.getByRole('link', { name: 'news' })).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByTestId('preview-blocked')).not.toBeInTheDocument()
    expectStaffPageUnmoved()
  })
})

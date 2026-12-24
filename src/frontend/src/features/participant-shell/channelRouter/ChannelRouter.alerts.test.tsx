/**
 * features/participant-shell/channelRouter/ChannelRouter.alerts.test.tsx
 * ---------------------------------------------------------------------------
 * `/alerts` is the shell's route (PRT-012): the real shell, alert bar and router,
 * with the nav config and the two alert reads stubbed on the shared client. The
 * channels are stubs; the portal stub carries the real `AlertsEntry`.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Link, MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { registerChannel } from '@/features/channels/routing'
import { resetChannelRegistryForTests } from '@/features/channels/routing/registry'
import { AlertsEntry } from '@/features/portal/alerts'
import { matchSocialRoute, socialPaths } from '@/features/social/layout/socialNavigation'
import { BrandThemeProvider } from '../BrandThemeProvider'
import { ShellLayout } from '../ShellLayout'
import { ChannelRouter } from './ChannelRouter'
import { resolveChannelPath } from './resolveChannelPath'

vi.mock('@/core/auth', async importOriginal => ({
  ...await importOriginal<typeof import('@/core/auth')>(),
  useSession: () => ({ accountId: 'acct-alerts' }),
}))

const consoleAlert = {
  id: 'a-1',
  severity: 'advisory',
  message: 'Boil water advisory for Zone 2',
  scenarioTime: '2026-12-02T14:00:00Z',
  href: null,
}

let enabled: Record<string, boolean> = {}
const realGet = api.get.bind(api)

const answer = (data: unknown) => Promise.resolve({ data, status: 200 })

beforeEach(() => {
  resetChannelRegistryForTests()
  vi.spyOn(api, 'get').mockImplementation(((url: string, config?: unknown) => {
    if (url === '/channel-nav-config') {
      return answer({
        channels: ['social', 'portal', 'news'].map(id => (
          { id, label: id, icon: id, enabled: enabled[id] ?? false }
        )),
        currentChannelId: 'social',
        hideWhenSingleChannel: true,
      })
    }
    if (url === '/alerts') return answer({ alerts: [consoleAlert] })
    if (url === '/alerts/history') return answer({ alerts: [consoleAlert], nextCursor: null })
    return realGet(url, config as never)
  }) as typeof api.get)

  registerChannel({
    id: 'social',
    pathPrefix: '/',
    navPath: '/home',
    element: (
      <section data-testid="channel-social">
        <h1>social heading</h1>
        <Link to={socialPaths.alerts()}>social alerts link</Link>
      </section>
    ),
    themeScope: ({ children }) => <div data-testid="social-scope">{children}</div>,
    claimsPath: pathname => matchSocialRoute(pathname) !== 'redirect',
  })
  registerChannel({
    id: 'portal',
    pathPrefix: '/portal',
    element: (
      <section data-testid="channel-portal">
        <h1>portal heading</h1>
        <AlertsEntry />
      </section>
    ),
    themeScope: ({ children }) => <>{children}</>,
  })
  registerChannel({
    id: 'news',
    pathPrefix: '/news',
    element: <h1>news heading</h1>,
    themeScope: ({ children }) => <div data-testid="channel-news">{children}</div>,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  resetChannelRegistryForTests()
})

function Probe() {
  const navigate = useNavigate()
  return (
    <>
      <output data-testid="location">{useLocation().pathname}</output>
      <button type="button" onClick={() => void navigate(1)}>history forward</button>
    </>
  )
}

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={client}>
        <ExerciseContextProvider>
          <BrandThemeProvider>
            <ShellLayout><ChannelRouter /></ShellLayout>
          </BrandThemeProvider>
          <Probe />
        </ExerciseContextProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

const location = () => screen.getByTestId('location').textContent

async function expectAlertsPage() {
  const page = await screen.findByTestId('pulse-alerts-page')
  expect(within(page).getByRole('heading', { level: 1, name: 'Alerts' })).toBeInTheDocument()
  expect(await within(page).findByText(consoleAlert.message)).toBeInTheDocument()
  expect(screen.getByTestId('pulse-brand-theme-scope')).toContainElement(page)
  expect(screen.queryByTestId('channel-not-found')).not.toBeInTheDocument()
  expect(screen.queryByTestId('social-scope')).not.toBeInTheDocument()
  expect(location()).toBe('/alerts')
}

describe('/alerts with Social disabled and the portal enabled', () => {
  beforeEach(() => {
    enabled = { social: false, portal: true }
  })

  it('the portal Alerts link reaches the history, and Back returns to the portal', async () => {
    const user = userEvent.setup()
    renderAt('/portal')

    await user.click(await screen.findByRole('link', { name: 'Alerts (1)' }))
    await expectAlertsPage()
    await waitFor(() => expect(document.title).toBe('Alerts'))

    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByTestId('channel-portal')).toBeInTheDocument()
  })

  it('the bar\'s "Details" (an alert with no href) reaches the history', async () => {
    const user = userEvent.setup()
    renderAt('/portal')

    await user.click(await screen.findByTestId('pulse-alert-bar-details'))
    await expectAlertsPage()
  })

  it('a cold load renders the page, and Back goes to the landing', async () => {
    const user = userEvent.setup()
    renderAt('/alerts')

    await expectAlertsPage()
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(location()).toBe('/portal'))
  })
})

describe('/alerts: cold load with Social and the portal off', () => {
  it('Back goes to the first enabled channel, not to a not-found', async () => {
    enabled = { social: false, portal: false, news: true }
    const user = userEvent.setup()
    renderAt('/alerts')
    await expectAlertsPage()

    await user.click(screen.getByRole('button', { name: 'Back' }))

    expect(await screen.findByTestId('channel-news')).toBeInTheDocument()
    expect(location()).toBe('/news')
  })
})

describe('/alerts: scroll position', () => {
  it('starts at the top when reached by a link, and leaves Forward / Back alone', async () => {
    enabled = { social: true, portal: true }
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const user = userEvent.setup()
    renderAt('/home')
    await screen.findByTestId('channel-social')

    await user.click(screen.getByRole('link', { name: 'social alerts link' }))
    await expectAlertsPage()
    expect(scrollTo).toHaveBeenCalledWith(0, 0)

    scrollTo.mockClear()
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByTestId('channel-social')
    await user.click(screen.getByRole('button', { name: 'history forward' }))
    await screen.findByTestId('pulse-alerts-page')
    expect(scrollTo).not.toHaveBeenCalled()
  })
})

describe('/alerts with Social enabled', () => {
  beforeEach(() => {
    enabled = { social: true, portal: true }
  })

  it.each([
    ['Social\'s own link', () => screen.findByRole('link', { name: 'social alerts link' })],
    ['the bar\'s "Details"', () => screen.findByTestId('pulse-alert-bar-details')],
  ])('%s reaches the shell page, and Back returns to Social', async (_label, find) => {
    const user = userEvent.setup()
    renderAt('/home')
    await screen.findByTestId('channel-social')

    await user.click(await find())
    await expectAlertsPage()

    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByTestId('channel-social')).toBeInTheDocument()
    expect(location()).toBe('/home')
  })
})

describe('resolveChannelPath: /alerts', () => {
  it.each(['/alerts', '/alerts/', '/Alerts'])('%s is the shell\'s, with no channel', path => {
    expect(resolveChannelPath(path, []).kind).toBe('alerts')
  })

  it('only the history itself: nothing below it', () => {
    expect(resolveChannelPath('/alerts/a-1', []).kind).toBe('not-found')
  })
})

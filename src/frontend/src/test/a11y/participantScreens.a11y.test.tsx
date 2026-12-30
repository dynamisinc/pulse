/**
 * test/a11y/participantScreens.a11y.test.tsx
 * ---------------------------------------------------------------------------
 * The accessibility gate for the participant screens (NFR-001, #680), one axe run per WHOLE
 * screen. It runs with the rest of the suite, so a serious or critical violation fails the PR
 * build. Component suites run the same check on single parts (`grep seriousAxeViolations`).
 *
 * What this cannot see: `test/axe.ts`.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetExerciseClock } from '@/core/clock'
import { resetTelemetryBuffer } from '@/core/telemetry'
import { DeviceCheckPage } from '@/features/deviceCheck/DeviceCheckPage'
import { GuestJoinPage } from '@/features/login/pages/GuestJoinPage'
import { JoinPage } from '@/features/login/pages/JoinPage'
import { ParticipantSignInPage } from '@/features/login/pages/ParticipantSignInPage'
import { renderChannel } from '@/features/social/layout/renderChannel.testUtils'
import { postStore } from '@/features/social/services/postStore'
import { seriousAxeViolations, type AcceptedAxeFinding } from '../axe'

// Whole-screen renders plus axe are slow on a loaded box.
vi.setConfig({ testTimeout: 60_000 })

beforeEach(() => {
  postStore.resetForTests({ withDemoFixtures: true })
})

afterEach(() => {
  postStore.resetForTests()
  resetExerciseClock()
  resetTelemetryBuffer()
})

/**
 * Label in Name findings a person reviewed and accepted (ACCESSIBILITY-AUDIT.md section 4). The
 * name holds the visible word; it says the count the way a screen reader should. Only these
 * elements are excused: the rule still runs on everything else on the social screens.
 */
const SOCIAL_LABEL_IN_NAME: readonly AcceptedAxeFinding[] = [
  {
    // Shows "1.4K"; named "Like, 1.4 thousand (1,450)".
    rule: 'label-content-name-mismatch',
    selector: 'button[data-action][aria-label*=" thousand ("], button[data-action][aria-label*=" million ("]',
    reviewed: 'audit section 4: Like and Reply counts',
  },
  {
    // Shows the badge "2" before "Notifications"; named "Notifications, 2 unread". Messages too.
    rule: 'label-content-name-mismatch',
    selector: 'a[href="/notifications"][aria-label$=" unread"], a[href="/messages"][aria-label$=" unread"]',
    reviewed: 'audit section 4: the notifications badge',
  },
]

function renderPage(path: string, route: string, page: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes><Route path={route} element={page} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('participant screens: no serious or critical axe violation', () => {
  it('sign in', async () => {
    renderPage('/sign-in', '/sign-in', <ParticipantSignInPage />)
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('device check', async () => {
    renderPage('/check', '/check', <DeviceCheckPage />)
    expect(await screen.findByRole('button', { name: 'Copy results' })).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('join by link, with no link in the address', async () => {
    renderPage('/join', '/join', <JoinPage />)
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('group join link: the name form', async () => {
    renderPage(`/join/guest/${'A'.repeat(22)}`, '/join/guest/:token', <GuestJoinPage />)
    expect(await screen.findByRole('textbox', { name: /your name/i })).toBeInTheDocument()
    expect(await seriousAxeViolations(document.body)).toEqual([])
  })

  it('home feed and composer, with a page heading', async () => {
    renderChannel({ entries: ['/home'] })
    await waitFor(() => expect(screen.getAllByTestId('post-card').length).toBeGreaterThan(0))
    expect(screen.getByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument()
    const user = userEvent.setup({ delay: null })
    const [composer] = screen.getAllByRole('textbox')
    if (composer === undefined) throw new Error('no composer on Home')
    await user.click(composer)
    await user.keyboard('Is the water safe in Zone 3?')
    expect(await seriousAxeViolations(document.body, SOCIAL_LABEL_IN_NAME)).toEqual([])
  })

  it.each([
    ['explore', '/explore', /#waterissues/i],
    ['notifications', '/notifications', /@dreyes_fh/],
    ['a post and its replies', '/i/status/post-fx-thread-root', /@/],
  ])('%s, once its content has loaded', async (_name, path, content) => {
    renderChannel({ entries: [path] })
    const main = await screen.findByTestId('social-main')
    await waitFor(() => expect(within(main).getAllByText(content).length).toBeGreaterThan(0))
    expect(await seriousAxeViolations(document.body, SOCIAL_LABEL_IN_NAME)).toEqual([])
  })
})

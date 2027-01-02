/**
 * Story 10 ACs, through the real channel element on the press mock: the "Approvals (n)" badge and
 * inbox, the draft-diff review, approve (one confirm), return (required note), the author's
 * returned banner and wire record, the cancelled-embargo trace, C-1, no leak, a11y.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation } from 'react-router-dom'
import { api } from '@/core/services/api'
import { queryClient as productionClient } from '@/core/services/queryClient'
import * as tokenStore from '@/core/auth/tokenStore'
import { axiosError } from '@/features/channels/data/dataTestUtils'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import {
  MOCK_PENDING_RELEASE_AUTHOR,
  MOCK_RETURNED_RELEASE_AUTHOR,
  completeApprovalMockPublish,
  pressMockAdapter,
  setApprovalMockPublish,
  setApprovalMockViewer,
  setPressMockScenario,
  MOCK_PUBLISHED_RELEASE_AUTHOR,
  MOCK_PUBLISHED_RELEASE_CONTENT,
  MOCK_RELEASE_DOCUMENT_MEDIA,
} from '../mocks'
import { formatBytes } from '../composer/sheet/draftModel'
import { installPressPublicMock } from '../mocks/installPressPublicMock'
import { PressChannel } from '../PressChannel'
import { matchPressRoute } from '../routeTable'
import {
  installComposerHarness,
  renderWithProviders,
} from '../composer/sheet/testing/composerTestUtils'
import { isApprovalDetail, isApprovalInbox, isAuditTrail } from './approvalContract'
import { waitingText } from './approvalText'
import { APPROVED_GRACE_READS, SLOW_POLL_MS, SLOW_READS } from './WireRecord'
import { ExerciseEndedProvider } from '@/features/participant-shell/writeGate'
import { ApprovalReview } from './ApprovalReview'
import {
  AUTHOR_POLL_MS,
  DESK_POLL_MS,
  NON_APPROVER_RECHECK_MS,
  approvalInboxKey,
  approvalReviewKey,
  useApprovalInbox,
} from './useApprovals'

vi.mock('@/core/exerciseContext', () => {
  const scope = { exerciseId: 'ex-1', timeZone: 'America/New_York' }
  // The release page's view telemetry reads the optional one.
  return { useExerciseContext: () => scope, useOptionalExerciseContext: () => scope }
})

const session = { isReadOnly: false, role: 'participant' }
vi.mock('@/core/auth', () => ({ useSession: () => session }))

installComposerHarness()

/** A decision on the open request, posted straight to the mock (another approver). */
async function decideInMock(id: string, verb: 'approve' | 'return', body: object) {
  const config = { adapter: pressMockAdapter }
  const { data } = await api.get<{ approval: { approvalId: string } }>(
    `/press/approvals/${id}`, config,
  )
  await api.post(
    `/press/approvals/${id}/${verb}`, { approvalId: data.approval.approvalId, ...body }, config,
  )
}

const PENDING = MOCK_PENDING_RELEASE_AUTHOR.id
const RETURNED = MOCK_RETURNED_RELEASE_AUTHOR.id

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>
}

function mountAt(path: string) {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/press/*" element={<PressChannel options={{ compose: { debounceMs: 30 } }} />} />
      </Routes>
      <Where />
    </>,
    path,
  )
}

const review = () => mountAt(`/press/approvals/${PENDING}`)
const approveButton = () => screen.findByRole('button', { name: 'Approve & release' })
const returnButton = () => screen.getByRole('button', { name: 'Return for revision' })
const noteBox = () => screen.getByRole('textbox', { name: /Note to the author/ })
const dialog = () => screen.getByRole('dialog')
const decisionCalls = (post: MockInstance<typeof api.post>) =>
  post.mock.calls.filter(call => /\/(approve|return)$/.test(call[0]))

/** Makes a release pending (or scheduled-pending) the way an author does. */
async function submit(id: string, extra: Record<string, unknown> = {}, verb = 'publish') {
  const { data } = await api.get<{ version: number }>(
    `/press/releases/${id}`, { adapter: pressMockAdapter },
  )
  await api.post(
    `/press/releases/${id}/${verb}`,
    { confirmed: true, version: data.version, ...extra },
    { adapter: pressMockAdapter },
  )
}

describe('the routes', () => {
  it('adds the inbox and the review to the press table', () => {
    expect(matchPressRoute('/press/approvals')).toEqual({ kind: 'approvals' })
    expect(matchPressRoute('/press/approvals/abc')).toEqual({ kind: 'approvalReview', releaseId: 'abc' })
  })
})

describe('inbox (D4-007)', () => {
  it('shows "Approvals (n)" in the Wire Room header to a routed approver', async () => {
    mountAt('/press/compose')
    const link = await screen.findByRole('link', { name: 'Approvals (1)' })
    expect(link.getAttribute('href')).toBe('/press/approvals')
  })

  it('shows a non-approver no affordance and announces nothing', async () => {
    setApprovalMockViewer({ approver: false })
    const get = vi.spyOn(api, 'get')
    mountAt('/press/compose')
    await screen.findByTestId('release-sheet')
    await waitFor(() => expect(get.mock.calls.some(c => c[0] === '/press/approvals')).toBe(true))
    await act(async () => {})
    expect(screen.queryByRole('link', { name: /Approvals/ })).toBeNull()
    expect(screen.getByTestId('composer-live').textContent).toBe('')
  })

  it('lists org, headline, author and the wait in scenario time', async () => {
    mountAt('/press/approvals')
    const row = within(await screen.findByTestId('approval-row'))
    expect(row.getByText('Harbor Point Fire Rescue')).toBeTruthy()
    expect(row.getByRole('link', { name: MOCK_PENDING_RELEASE_AUTHOR.headline })
      .getAttribute('href')).toBe(`/press/approvals/${PENDING}`)
    expect(row.getByText('Marcus Reyes')).toBeTruthy()
    // Submitted 15:40-06:00 (21:40Z); the pinned scenario clock is 16:05Z: not yet waiting.
    expect(row.getByText(/waiting 0m/)).toBeTruthy()
    // The list is the page: no badge is repeated above it.
    expect(screen.queryByTestId('approvals-desk')).toBeNull()
  })

  it('words the wait from two scenario instants', () => {
    const at = '2026-12-02T16:00:00Z'
    const plus = (minutes: number) => Date.parse(at) + minutes * 60_000
    expect(waitingText(at, plus(12))).toBe('waiting 12m')
    expect(waitingText(at, plus(65))).toBe('waiting 1h 5m')
    expect(waitingText(at, plus(1500))).toBe('waiting 1d 1h')
    expect(waitingText(at, plus(-5))).toBe('waiting 0m')
  })

  it('announces a new arrival politely, not what was already waiting', async () => {
    const { client } = mountAt('/press/approvals')
    await screen.findByTestId('approval-row')
    const live = screen.getByTestId('desk-announcer')
    expect(live.getAttribute('aria-live')).toBe('polite')
    expect(live.textContent).toBe('')
    await submit(RETURNED)
    await act(() => client.invalidateQueries({ queryKey: approvalInboxKey('ex-1') }))
    await waitFor(() => expect(live.textContent).toContain('1 new release to approve'))
    expect(screen.getAllByTestId('approval-row')).toHaveLength(2)
  })

  it('says so when nothing waits', async () => {
    setApprovalMockViewer({ approver: false })
    mountAt('/press/approvals')
    expect(await screen.findByText('Nothing is waiting for your approval.')).toBeTruthy()
  })

  it('offers a retry when the list does not load', async () => {
    const get = vi.spyOn(api, 'get').mockRejectedValue(axiosError(500))
    mountAt('/press/approvals')
    expect(await screen.findByRole('button', { name: 'Try again' }, { timeout: 8000 })).toBeTruthy()
    expect(get).toHaveBeenCalled()
  }, 12_000)
})

describe('review', () => {
  it('shows the release on its letterhead with its contact and what was requested', async () => {
    review()
    const paper = within(await screen.findByTestId('review-paper'))
    expect(paper.getByText('Harbor Point Fire Rescue')).toBeTruthy()
    expect(paper.getByRole('heading', { name: MOCK_PENDING_RELEASE_AUTHOR.headline })).toBeTruthy()
    expect(paper.getByTestId('sanitized-body').textContent).toContain('Dock Road is closed')
    expect(paper.getByText(/Marcus Reyes \u00b7 404-555-0177/)).toBeTruthy()
    expect(screen.getByText('Submitted by Marcus Reyes')).toBeTruthy()
    expect(screen.getByText('Requested: release as soon as it is approved; no social post')).toBeTruthy()
    expect(screen.getByTestId('no-diff')).toBeTruthy()
  })

  it('shows the changes since the last version the approver saw', async () => {
    // Returned, edited, resubmitted.
    const { data } = await api.get<{ version: number }>(
      `/press/releases/${RETURNED}`, { adapter: pressMockAdapter },
    )
    await api.put(`/press/releases/${RETURNED}`, {
      version: data.version, headline: 'Warehouse fire on Dock Road is out',
    }, { adapter: pressMockAdapter })
    await submit(RETURNED)
    mountAt(`/press/approvals/${RETURNED}`)
    const diff = within(await screen.findByTestId('draft-diff'))
    expect(diff.getByText('Headline changed')).toBeTruthy()
    expect(diff.getByText(MOCK_RETURNED_RELEASE_AUTHOR.headline).closest('del')?.textContent)
      .toContain('\u2212 Removed')
    expect(diff.getByText('Warehouse fire on Dock Road is out').closest('ins')?.textContent)
      .toContain('+ Added')
  })

  it('a release that is not routed to you is one plain not-found', async () => {
    setApprovalMockViewer({ approver: false })
    review()
    expect(await screen.findByText('That release is not waiting for your approval.')).toBeTruthy()
    expect(screen.queryByTestId('review-paper')).toBeNull()
  })

  it('renders only the DTO fields: no wall clock, human id or actor kind (XC-002)', async () => {
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      const response = await real<Record<string, unknown>>(url, config)
      if (!url.startsWith('/press/approvals/')) return response
      const data = response.data as { audit: object[], approval: object }
      return {
        ...response,
        data: {
          ...data,
          approval: { ...data.approval, wallClock: '2031-05-05T01:02:03Z', actingHumanId: 'human-77' },
          audit: data.audit.map(e => ({ ...e, wallClock: '2031-05-05T01:02:03Z', actorKind: 'staff' })),
        },
      }
    })
    review()
    await screen.findByTestId('wire-record')
    expect(document.body.textContent).not.toMatch(/2031|human-77|staff/i)
  })

  it('a controller playing the approver gets the identical view (C-1)', async () => {
    session.role = 'participant'
    const first = review()
    await approveButton()
    const asParticipant = first.container.textContent
    first.unmount()
    session.role = 'controller'
    const second = review()
    await approveButton()
    expect(second.container.textContent).toBe(asParticipant)
    session.role = 'participant'
  })

  it('has no decision controls in a read-only session', async () => {
    session.isReadOnly = true
    review()
    expect(await screen.findByText(/Decisions cannot be made right now/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Approve & release' })).toBeNull()
    session.isReadOnly = false
  })
})

describe('approve = one confirm', () => {
  it('restates org, headline and timing; Escape sends nothing', async () => {
    const post = vi.spyOn(api, 'post')
    review()
    const opener = await approveButton()
    await userEvent.click(opener)
    const box = within(dialog())
    expect(box.getByText('Harbor Point Fire Rescue')).toBeTruthy()
    expect(box.getByText(MOCK_PENDING_RELEASE_AUTHOR.headline)).toBeTruthy()
    expect(box.getByText('Now')).toBeTruthy()
    // Focus is trapped in the dialog.
    expect(dialog().contains(document.activeElement)).toBe(true)
    await userEvent.tab()
    await userEvent.tab()
    await userEvent.tab()
    expect(dialog().contains(document.activeElement)).toBe(true)
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(decisionCalls(post)).toEqual([])
    expect(document.activeElement).toBe(opener)
  })

  it('releases it, says so, and the inbox updates', async () => {
    const post = vi.spyOn(api, 'post')
    review()
    await userEvent.click(await approveButton())
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Approve & release' }))
    const result = await screen.findByTestId('review-result')
    expect(result.textContent).toContain('Approved. Released to the wire.')
    expect(document.activeElement).toBe(result)
    expect(decisionCalls(post).map(c => [c[0], c[1]])).toEqual([
      [`/press/approvals/${PENDING}/approve`,
        { confirmed: true, approvalId: expect.any(String), version: 1 }],
    ])
    expect(screen.queryByRole('button', { name: 'Approve & release' })).toBeNull()
    expect(await screen.findByTestId('approval-status')).toBeTruthy()
    await userEvent.click(screen.getByRole('link', { name: 'All approvals' }))
    expect(await screen.findByText('Nothing is waiting for your approval.')).toBeTruthy()
  })

  it('states the author\u2019s embargo time and embargoes on approval', async () => {
    await submit(RETURNED, { scenarioTime: '2026-12-02T13:00:00-05:00' }, 'schedule')
    mountAt(`/press/approvals/${RETURNED}`)
    await userEvent.click(await approveButton())
    expect(within(dialog()).getByText(/Embargoed until Dec 2, 2026, 1:00 PM EST/)).toBeTruthy()
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Approve & release' }))
    expect((await screen.findByTestId('review-result')).textContent)
      .toContain('Approved. Embargoed until Dec 2, 2026, 1:00 PM EST.')
  })

  it('tells the submitter another approver must approve, but lets them return it', async () => {
    setApprovalMockViewer({ canApprove: false })
    review()
    expect(await screen.findByText(/another approver must approve it/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Approve & release' })).toBeNull()
    expect(returnButton()).toBeTruthy()
  })

  it.each([
    [409, 'This release is no longer waiting for approval.', /no longer waiting for approval/],
    [409, 'Row 42 conflict.', /already decided/],
    [
      409,
      'The release was approved, but it could not be published. The author can publish it '
        + 'without a new approval: The outlet is off.',
      /without a new approval: The outlet is off\./,
    ],
    [
      409,
      'The release was approved, but it could not be published, and it changed afterwards, so '
        + 'the approval no longer covers it: The outlet is off.',
      /no longer covers it/,
    ],
    [
      409,
      "This request's publishing time cannot be read, so it cannot be approved. Return it to "
        + 'the author so they can submit it again.',
      /publishing time cannot be read/,
    ],
    [
      403,
      'You submitted or wrote this release, so another approver must approve it.',
      /You submitted or wrote this release/,
    ],
    [423, '', /paused right now/],
    [429, '', /faster than the wire allows/],
    [404, '', /no longer waiting for you/],
  ])('words a %i refusal and never shows the server string', async (status, detail, expected) => {
    vi.spyOn(api, 'post').mockRejectedValue(axiosError(status, { detail }))
    review()
    await userEvent.click(await approveButton())
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Approve & release' }))
    const problem = await screen.findByTestId('review-problem')
    expect(problem.textContent).toMatch(expected)
    expect(screen.getByTestId('review-live').textContent).toBe(problem.textContent)
  })

  it('no answer: re-reads and reports what landed, without re-sending', async () => {
    const real = api.post.bind(api)
    const post = vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
      await real(url, body, config)
      throw axiosError(504)
    })
    review()
    await userEvent.click(await approveButton())
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Approve & release' }))
    expect((await screen.findByTestId('review-problem')).textContent)
      .toContain('this release now shows as approved')
    expect(decisionCalls(post)).toHaveLength(1)
  })

  it('no answer and nothing changed: says it may or may not have gone through', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(axiosError(502))
    review()
    await userEvent.click(await approveButton())
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Approve & release' }))
    expect((await screen.findByTestId('review-problem')).textContent).toContain('may or may not')
  })

  it('sends nothing when the page is now someone else', async () => {
    const post = vi.spyOn(api, 'post')
    review()
    await userEvent.click(await approveButton())
    vi.spyOn(tokenStore, 'isPageIdentityCurrent').mockReturnValue(false)
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Approve & release' }))
    expect((await screen.findByTestId('review-problem')).textContent).toContain('Nothing was sent')
    expect(decisionCalls(post)).toEqual([])
  })
})

describe('a release that changed under the approver (story 06 gate 1)', () => {
  it('re-reads on the 409, shows what changed and asks for a fresh review', async () => {
    const realGet = api.get.bind(api)
    let changed = false
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      const response = await realGet<Record<string, unknown>>(url, config)
      if (!changed || url !== `/press/approvals/${PENDING}`) return response
      const data = response.data as { release: object }
      return {
        ...response,
        data: { ...data, release: { ...data.release, headline: 'Dock Road reopens', version: 2 } },
      }
    })
    const post = vi.spyOn(api, 'post').mockImplementationOnce(() => {
      changed = true
      return Promise.reject(axiosError(409, { detail: 'This release has changed.' }))
    })
    review()
    await userEvent.click(await approveButton())
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Approve & release' }))
    const box = within(await screen.findByTestId('changed-since-review'))
    expect(box.getByText('Dock Road reopens').closest('ins')).toBeTruthy()
    expect(box.getByText(MOCK_PENDING_RELEASE_AUTHOR.headline).closest('del')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Approve & release' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Return for revision' })).toBeNull()
    await userEvent.click(box.getByRole('button', { name: 'I have read the changes' }))
    expect(screen.queryByTestId('changed-since-review')).toBeNull()
    await userEvent.click(await approveButton())
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Approve & release' }))
    await waitFor(() => expect(decisionCalls(post)).toHaveLength(2))
    expect(decisionCalls(post)[1]?.[1])
      .toEqual({ confirmed: true, approvalId: expect.any(String), version: 2 })
  })

  it('shows the server\u2019s content-changed message and offers to reload', async () => {
    const message = 'This release has changed since it was submitted for approval. '
      + 'Return it to the author so they can submit it again.'
    vi.spyOn(api, 'post').mockRejectedValue(axiosError(409, { detail: message }))
    review()
    await userEvent.click(await approveButton())
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Approve & release' }))
    expect((await screen.findByTestId('review-problem')).textContent).toBe(message)
    const get = vi.spyOn(api, 'get')
    // Approve is gone for this request; returning it stays.
    expect(screen.queryByRole('button', { name: 'Approve & release' })).toBeNull()
    expect(returnButton()).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Reload the release and its changes' }))
    await waitFor(() => expect(get.mock.calls.map(c => c[0]))
      .toContain(`/press/approvals/${PENDING}`))
  })

  it('refuses a participant body that says bypassed', () => {
    expect(isAuditTrail([{
      id: 'a', kind: 'bypassed', by: null, scenarioTime: '2026-12-02T15:00:00Z',
      note: null, timing: null,
    }])).toBe(false)
  })

  it('words a closed request neutrally, with no actor', async () => {
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => (
      url.endsWith('/audit')
        ? {
          data: [{
            id: 'c1', kind: 'closed', by: null,
            scenarioTime: '2026-12-02T15:00:00Z', note: null, timing: null,
          }],
        } as never
        : real(url, config)
    ))
    mountAt(`/press/compose/${PENDING}`)
    expect((await screen.findByTestId('wire-record')).textContent)
      .toContain('Approval request closed, Dec 2, 2026, 10:00 AM EST')
  })
})

interface ReviewBody {
  readonly approval: Record<string, unknown>
  readonly release: Record<string, unknown>
}

/** Lets a test change what the next reads of the review answer. */
function reviewReads() {
  const real = api.get.bind(api)
  const state: { patch: ((data: ReviewBody) => object) | null, status: number | null } = {
    patch: null, status: null,
  }
  vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
    if (url !== `/press/approvals/${PENDING}`) return real(url, config)
    if (state.status !== null) throw axiosError(state.status)
    const response = await real<ReviewBody>(url, config)
    const data = state.patch === null ? response.data : state.patch(response.data)
    return { ...response, data } as never
  })
  return state
}

const newHeadline = (data: ReviewBody) =>
  ({ ...data, release: { ...data.release, headline: 'Dock Road reopens', version: 2 } })

describe('a poll that changes the review', () => {
  const poll = (client: QueryClient) =>
    act(() => client.invalidateQueries({ queryKey: approvalReviewKey('ex-1', PENDING) }))

  it('closes an open confirm, announces why and moves focus to the change', async () => {
    const reads = reviewReads()
    const post = vi.spyOn(api, 'post')
    const { client } = review()
    await userEvent.click(await approveButton())
    expect(dialog()).toBeTruthy()
    reads.patch = newHeadline
    await poll(client)
    const acknowledge = await screen.findByRole('button', { name: 'I have read the changes' })
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(acknowledge))
    expect(screen.getByTestId('review-live').textContent)
      .toContain('This release changed while you were reviewing it.')
    expect(screen.queryByRole('textbox', { name: /Note to the author/ })).toBeNull()
    expect(decisionCalls(post)).toEqual([])
    await userEvent.click(acknowledge)
    expect(document.activeElement).toBe(screen.getByTestId('review-paper'))
  })

  it('offers fresh decisions when the release is submitted again', async () => {
    const reads = reviewReads()
    const { client } = review()
    await approveButton()
    await userEvent.type(noteBox(), 'Again please.')
    await userEvent.click(returnButton())
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Return to author' }))
    await screen.findByTestId('review-result')
    reads.patch = data => ({
      ...data,
      approval: {
        ...data.approval, approvalId: 'second-request', status: 'pending', canApprove: true,
      },
    })
    await poll(client)
    await userEvent.click(await screen.findByRole('button', { name: 'I have read the changes' }))
    expect(await approveButton()).toBeTruthy()
    expect(screen.queryByTestId('review-result')).toBeNull()
    // The note written about the earlier request is gone.
    expect(noteBox()).toHaveProperty('value', '')
  })

  it.each([403, 404])('keeps a known decision on the page after a %i', async status => {
    const reads = reviewReads()
    const { client } = review()
    await userEvent.click(await approveButton())
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Approve & release' }))
    await screen.findByTestId('review-result')
    reads.status = status
    await poll(client)
    expect(screen.getByTestId('review-result').textContent).toContain('Approved.')
  })
})

describe('writes closing under an open confirm', () => {
  it('closes it', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const tree = (ended: boolean) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ExerciseEndedProvider ended={ended}>
            <ApprovalReview releaseId={PENDING} />
          </ExerciseEndedProvider>
        </MemoryRouter>
      </QueryClientProvider>
    )
    const view = render(tree(false))
    await userEvent.click(await approveButton())
    view.rerender(tree(true))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('the desk strip', () => {
  it('speaks only where the page has no arrival announcer of its own', async () => {
    // The wire, newsroom and release pages are covered in `wire/WireContainer.test.tsx`.
    mountAt('/press/approvals')
    expect(await screen.findByTestId('desk-announcer')).toBeTruthy()
  })

  it('the mock refuses an approve that names no version', async () => {
    await expect(api.post(`/press/approvals/${PENDING}/approve`, { confirmed: true },
      { adapter: pressMockAdapter })).rejects.toMatchObject({ response: { status: 400 } })
  })
})

describe('polling (NFR-002)', () => {
  const run = async () => {
    const client = new QueryClient()
    const wrapper = ({ children }: { readonly children: ReactNode }) =>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const hook = renderHook(() => useApprovalInbox(20), { wrapper })
    await new Promise(resolve => setTimeout(resolve, 250))
    hook.unmount()
  }

  it('keeps asking while it is answered', async () => {
    const get = vi.spyOn(api, 'get')
    await run()
    expect(get.mock.calls.length).toBeGreaterThan(2)
  })

  it.each([401, 403, 404])('stops after a %i', async status => {
    const get = vi.spyOn(api, 'get').mockRejectedValue(axiosError(status))
    await run()
    expect(get).toHaveBeenCalledTimes(1)
  })
})

describe('return requires a note (D4-007)', () => {
  it('stays disabled, with the reason announced, until the trimmed note has text', async () => {
    const post = vi.spyOn(api, 'post')
    review()
    await approveButton()
    const button = returnButton()
    const reason = 'Write a note to the author first. A return needs a note.'
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent)
      .toBe(reason)
    await userEvent.click(button)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByTestId('review-live').textContent).toBe(reason)
    await userEvent.type(noteBox(), '   ')
    expect(button.getAttribute('aria-disabled')).toBe('true')
    await userEvent.type(noteBox(), 'Confirm the road name.')
    expect(button.getAttribute('aria-disabled')).toBe('false')
    expect(decisionCalls(post)).toEqual([])
  })

  it('refuses a note over 2000 characters', async () => {
    review()
    await approveButton()
    fireEvent.change(noteBox(), { target: { value: 'x'.repeat(2001) } })
    expect(returnButton().getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByText(/2000 characters or fewer/)).toBeTruthy()
  })

  it('confirms once, sends the trimmed note, and the release leaves the inbox', async () => {
    const post = vi.spyOn(api, 'post')
    review()
    await approveButton()
    await userEvent.type(noteBox(), '  Confirm the road name.  ')
    await userEvent.click(returnButton())
    expect(within(dialog()).getByText('Confirm the road name.')).toBeTruthy()
    expect(decisionCalls(post)).toEqual([])
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Return to author' }))
    expect((await screen.findByTestId('review-result')).textContent).toContain('Returned to the author')
    expect(decisionCalls(post).map(c => [c[0], c[1]])).toEqual([
      [`/press/approvals/${PENDING}/return`,
        { approvalId: expect.any(String), note: 'Confirm the road name.', version: 1 }],
    ])
    await userEvent.click(screen.getByRole('link', { name: 'All approvals' }))
    expect(await screen.findByText('Nothing is waiting for your approval.')).toBeTruthy()
  })
})

describe('the author sees the return', () => {
  const banner = () => screen.findByTestId('returned-banner')

  it('shows the banner with approver, scenario time and note, and a row on the desk', async () => {
    mountAt(`/press/compose/${RETURNED}`)
    const text = (await banner()).textContent
    expect(text).toContain('Returned for revision')
    expect(text).toContain('Chief Alana Pierce, Dec 2, 2026, 4:12 PM EST')
    expect(text).toContain(MOCK_RETURNED_RELEASE_AUTHOR.returnNote?.text)
    // The open sheet is not repeated above itself.
    expect(screen.queryByRole('link', { name: /Returned for revision:/ })).toBeNull()
  })

  it('lists the returned release for its author elsewhere in the wire', async () => {
    mountAt('/press/compose')
    const row = await screen.findByRole('link', {
      name: `Returned for revision: ${MOCK_RETURNED_RELEASE_AUTHOR.headline}`,
    })
    expect(row.getAttribute('href')).toBe(`/press/compose/${RETURNED}`)
  })

  it('stays through edits until the author resubmits', async () => {
    mountAt(`/press/compose/${RETURNED}`)
    await banner()
    await userEvent.type(screen.getByRole('textbox', { name: 'Headline' }), ' (updated)')
    await userEvent.tab()
    await waitFor(() => expect(screen.getByTestId('autosave-status').textContent).toMatch(/Saved/))
    expect((await banner()).textContent).toContain('Chief Alana Pierce')
    await userEvent.click(screen.getByRole('button', { name: 'Submit for approval' }))
    await userEvent.click(within(await screen.findByRole('dialog'))
      .getByRole('button', { name: 'Submit for approval' }))
    await screen.findByRole('heading', { name: 'Pending approval' })
    await waitFor(() => expect(screen.queryByTestId('returned-banner')).toBeNull())
  })

  it('follows a decision made while the author is looking at the sheet', async () => {
    const { client } = mountAt(`/press/compose/${PENDING}`)
    await screen.findByRole('heading', { name: 'Pending approval' })
    await decideInMock(PENDING, 'return', { note: 'Add the detour.' })
    await act(() => client.invalidateQueries({ queryKey: ['press', 'ex-1', 'audit'] }))
    expect((await banner()).textContent).toContain('Add the detour.')
    expect(screen.queryByRole('heading', { name: 'Pending approval' })).toBeNull()
    expect(screen.getByTestId('composer-live').textContent)
      .toContain('Returned for revision by Chief Alana Pierce.')
  })
})

describe('the wire record (D4-002)', () => {
  it('shows a cancelled embargo to approvers and to the author\u2019s org', async () => {
    setPressMockScenario('activeNewsrooms')
    await submit(RETURNED, { scenarioTime: '2026-12-02T13:00:00-05:00' }, 'schedule')
    const held = await api.get<{ version: number }>(
      `/press/releases/${RETURNED}`, { adapter: pressMockAdapter },
    )
    await decideInMock(RETURNED, 'approve', { confirmed: true, version: held.data.version })
    const { data } = await api.get<{ version: number }>(
      `/press/releases/${RETURNED}`, { adapter: pressMockAdapter },
    )
    await api.post(`/press/releases/${RETURNED}/unschedule`,
      { confirmed: true, version: data.version }, { adapter: pressMockAdapter })
    const line = /Embargo cancelled by Dana Whitfield, Dec 2, 2026, 11:05 AM EST/

    const inbox = mountAt('/press/approvals')
    expect((await screen.findByTestId('approval-notice')).textContent).toMatch(line)
    inbox.unmount()
    const approver = mountAt(`/press/approvals/${RETURNED}`)
    expect((await screen.findByTestId('wire-record')).textContent).toMatch(line)
    approver.unmount()
    mountAt(`/press/compose/${RETURNED}`)
    expect((await screen.findByTestId('wire-record')).textContent).toMatch(line)
  })

  it('tells the author an approval stands on a release that did not go out', async () => {
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      if (!url.endsWith('/audit')) return real(url, config)
      return {
        data: [{
          id: 'a1', kind: 'approved', by: { displayName: 'J. Alvarez' },
          scenarioTime: '2026-12-02T15:00:00Z', note: null, timing: null,
        }],
      } as never
    })
    setPressMockScenario('activeNewsrooms')
    await api.put(`/press/releases/${RETURNED}`, { version: 4 }, { adapter: pressMockAdapter })
    mountAt(`/press/compose/${RETURNED}`)
    expect((await screen.findByTestId('standing-approval')).textContent)
      .toContain('Approved by J. Alvarez, Dec 2, 2026, 10:00 AM EST, but not released.')
  })
})

describe('what will go out (story 06 contract)', () => {
  const POST = 'Road closed at Dock Road.\nUse Pier Street.'

  it('shows an idle approver "Approvals (0)"', async () => {
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation(async (url, config) =>
      url === '/press/approvals'
        ? { data: { pending: [], notices: [], isApprover: true } } as never
        : real(url, config))
    mountAt('/press/compose')
    expect(await screen.findByRole('link', { name: 'Approvals (0)' })).toBeTruthy()
  })

  it('shows the exact social post text on the review and in the confirm', async () => {
    await submit(RETURNED, { crossPost: { text: POST } })
    mountAt(`/press/approvals/${RETURNED}`)
    const section = await screen.findByTestId('social-post')
    expect(section.querySelector('p')?.textContent).toBe(POST)
    await userEvent.click(await approveButton())
    expect(dialog().textContent).toContain('Use Pier Street.')
  })

  it('asks for a re-read when only the social post changes', async () => {
    const reads = reviewReads()
    const { client } = review()
    await approveButton()
    reads.patch = data => ({
      ...data,
      approval: { ...data.approval, crossPost: true, crossPostText: '<b>New words</b>' },
    })
    await act(() => client.invalidateQueries({ queryKey: approvalReviewKey('ex-1', PENDING) }))
    await screen.findByRole('button', { name: 'I have read the changes' })
    expect(screen.queryByRole('button', { name: 'Approve & release' })).toBeNull()
    // Rendered as text, never as markup.
    expect(screen.getByTestId('social-post').querySelector('b')).toBeNull()
    expect(screen.getByTestId('social-post').textContent).toContain('<b>New words</b>')
  })

  it('offers only Return when the content changed since it was submitted', async () => {
    const reads = reviewReads()
    const { client } = review()
    await userEvent.click(await approveButton())
    reads.patch = data => ({
      ...data,
      contentChanged: true,
      diff: {
        baseline: { approvalId: 'a', outcome: 'pending', scenarioTime: '2026-12-02T09:53:00-06:00' },
        headline: { before: 'Old', after: 'New' },
        dateline: null,
        contact: [],
        document: null,
        bodyChanged: false,
        body: [],
      },
    })
    await act(() => client.invalidateQueries({ queryKey: approvalReviewKey('ex-1', PENDING) }))
    expect(await screen.findByText(/it can only be returned/)).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Approve & release' })).toBeNull()
    expect(returnButton()).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Changed since it was submitted' })).toBeTruthy()
  })

  it('puts the release on the org letterhead, or its name alone', async () => {
    const reads = reviewReads()
    const { client } = review()
    const head = await screen.findByTestId('review-letterhead')
    const bare = head.textContent ?? ''
    reads.patch = data => ({
      ...data,
      release: {
        ...data.release,
        letterhead: { logo: null, address: '14 Quay Street', defaultContact: null },
      },
    })
    await act(() => client.invalidateQueries({ queryKey: approvalReviewKey('ex-1', PENDING) }))
    await waitFor(() => expect(head.textContent).toContain('14 Quay Street'))
    reads.patch = data => ({ ...data, release: { ...data.release, letterhead: null } })
    await act(() => client.invalidateQueries({ queryKey: approvalReviewKey('ex-1', PENDING) }))
    await waitFor(() => expect(head.textContent).not.toContain('14 Quay Street'))
    expect(bare.length).toBeGreaterThan(0)
    expect(head.querySelector('p')?.textContent).toBeTruthy()
  })
})

describe('never a decision on a request that was not read (re-review F2)', () => {
  const confirmApprove = () =>
    userEvent.click(within(dialog()).getByRole('button', { name: 'Approve & release' }))

  it('sends nothing when it was returned and resubmitted under the open confirm', async () => {
    await submit(RETURNED, { crossPost: { text: 'First words.' } })
    const post = vi.spyOn(api, 'post')
    mountAt(`/press/approvals/${RETURNED}`)
    await userEvent.click(await approveButton())
    // Another approver returns it; the author resubmits with new post text, same version.
    await decideInMock(RETURNED, 'return', { note: 'Reword the post.' })
    await submit(RETURNED, { crossPost: { text: 'Second words.' } })
    post.mockClear()
    await confirmApprove()
    expect((await screen.findByTestId('review-problem')).textContent)
      .toContain('Nothing was sent. Read the changes')
    expect(decisionCalls(post)).toEqual([])
    expect(screen.getByTestId('social-post').textContent).toContain('Second words.')
    expect(screen.getByRole('button', { name: 'I have read the changes' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Approve & release' })).toBeNull()
  })

  it('re-reads after a 409 for a stale approvalId and asks for the new request to be read', async () => {
    const reads = reviewReads()
    // Superseded between the re-read and the verb: only the server can see it.
    const post = vi.spyOn(api, 'post').mockImplementation(async () => {
      reads.patch = data => ({
        ...data, approval: { ...data.approval, approvalId: 'second-request' },
      })
      throw axiosError(409, {
        detail: 'This release was resubmitted since you opened it. Review it again.',
      })
    })
    review()
    await userEvent.click(await approveButton())
    await confirmApprove()
    await waitFor(() => expect(decisionCalls(post)).toHaveLength(1))
    expect(await screen.findByRole('button', { name: 'I have read the changes' })).toBeTruthy()
    expect(screen.getByText(/submitted this release again/)).toBeTruthy()
    expect(screen.getByTestId('review-problem').textContent)
      .toContain('This release was resubmitted since you opened it. Review it again.')
  })

  it('the mock refuses a decision naming no request, or a superseded one', async () => {
    const config = { adapter: pressMockAdapter }
    const url = `/press/approvals/${PENDING}/approve`
    await expect(api.post(url, { confirmed: true, version: 1 }, config))
      .rejects.toMatchObject({ response: { status: 400 } })
    for (const approvalId of ['old', '00000000-0000-0000-0000-000000000000']) {
      await expect(api.post(url, { confirmed: true, version: 1, approvalId }, config))
        .rejects.toMatchObject({ response: { status: 400 } })
    }
    const superseded = '11111111-1111-4111-8111-111111111111'
    await expect(api.post(url, { confirmed: true, version: 1, approvalId: superseded }, config))
      .rejects.toMatchObject({ response: { status: 409 } })
  })
})

describe('changes made under the approver are always named (re-review F3)', () => {
  const image = (id: string, alt: string) => ({
    id, kind: 'image', role: 'attachment', url: `/m/${id}.jpg`, posterUrl: null,
    contentType: 'image/jpeg', width: 4, height: 3, durationSec: null, alt, caption: null,
  })
  const BODY = '<p>Stay clear of <a href="https://a.example/one">Dock Road</a>.</p>'

  it.each([
    ['formatting only', { bodyHtml: BODY.replace('Stay clear', '<strong>Stay clear</strong>') },
      'Formatting or links changed.'],
    ['a link only', { bodyHtml: BODY.replace('/one', '/two') }, 'Formatting or links changed.'],
    ['an image swap', { media: [image('two', 'A road')] }, 'Images changed'],
    ['an alt text', { media: [image('one', 'A flooded road')] }, 'Images changed'],
  ])('%s', async (_, change, words) => {
    const reads = reviewReads()
    const base = (data: ReviewBody) => ({
      ...data, release: { ...data.release, bodyHtml: BODY, media: [image('one', 'A road')] },
    })
    reads.patch = base
    const { client } = review()
    await approveButton()
    reads.patch = data => {
      const read = base(data)
      return { ...read, release: { ...read.release, ...change } }
    }
    await act(() => client.invalidateQueries({ queryKey: approvalReviewKey('ex-1', PENDING) }))
    const panel = await screen.findByTestId('changed-since-review')
    expect(panel.textContent).toContain(words)
    expect(panel.textContent).not.toContain('Nothing has changed')
  })
})

describe('a decision made elsewhere (re-review F4)', () => {
  it('closes the confirm, announces the status and focuses the status line', async () => {
    const { client } = review()
    await userEvent.click(await approveButton())
    await decideInMock(PENDING, 'return', { note: 'Hold it.' })
    await act(() => client.invalidateQueries({ queryKey: approvalReviewKey('ex-1', PENDING) }))
    const status = await screen.findByTestId('approval-status')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByTestId('review-live').textContent)
      .toContain('This release has been returned to its author.')
    await waitFor(() => expect(document.activeElement).toBe(status))
  })

  it('a refusal that takes Approve away leaves focus on what says why', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(axiosError(409, {
      detail: 'This release has changed since it was submitted for approval.',
    }))
    review()
    await userEvent.click(await approveButton())
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Approve & release' }))
    const problem = await screen.findByTestId('review-problem')
    await waitFor(() => expect(document.activeElement).toBe(problem))
  })
})

describe('one activity region per page (re-review F6)', () => {
  // The release page reads the public route too.
  let uninstall = () => {}
  beforeEach(() => {
    uninstall = installPressPublicMock()
  })
  afterEach(() => uninstall())

  const polite = () => Array.from(document.querySelectorAll('[aria-live="polite"]'))
    .map(node => node.getAttribute('data-testid'))

  it.each([
    ['review', `/press/approvals/${PENDING}`, 'review-paper', 'review-live', ['review-live']],
    ['composer', '/press/compose', 'release-sheet', 'composer-live',
      ['composer-live', 'autosave-live']],
    ['revise', `/press/compose/${MOCK_PUBLISHED_RELEASE_AUTHOR.id}/revise`, 'revise-panel',
      'composer-live', ['composer-live', 'autosave-live']],
    ['release', MOCK_PUBLISHED_RELEASE_CONTENT.permalink, 'release-paper',
      'revise-announcer', ['revise-announcer']],
  ])('speaks new arrivals through the %s page region', async (_, path, ready, region, regions) => {
    const { client } = mountAt(path)
    await screen.findByTestId(ready)
    await screen.findByTestId(region)
    await act(async () => {})
    expect(polite()).toEqual(regions)
    await submit(RETURNED)
    await act(() => client.invalidateQueries({ queryKey: approvalInboxKey('ex-1') }))
    await waitFor(() => expect(screen.getByTestId(region).textContent)
      .toContain('1 new release to approve'))
  })
})

describe('the sheet keeps following a decision until the release catches up (re-review F1)', () => {
  const URL = `/press/releases/${PENDING}`
  const heading = (name: string) => screen.queryByRole('heading', { name })
  const note = () => screen.queryByTestId('standing-approval')?.textContent ?? ''

  /**
   * The sheet waiting, under fake timers: every read below comes from a poll interval, never
   * from a test invalidating a query. `reads()` counts the release reads since the decision.
   */
  async function waitingSheet() {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
      shouldAdvanceTime: true,
    })
    vi.setSystemTime(Date.parse('2031-01-01T00:00:00Z'))
    mountAt(`/press/compose/${PENDING}`)
    await screen.findByRole('heading', { name: 'Pending approval' })
    const real = api.get.bind(api)
    const state = { failures: 0 }
    const get = vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      if (url === URL && state.failures > 0) {
        state.failures -= 1
        throw axiosError(500)
      }
      return real(url, config)
    })
    const reads = () => get.mock.calls.filter(call => call[0] === URL).length
    const approve = async () => {
      const { data } = await api.get<{ version: number }>(URL, { adapter: pressMockAdapter })
      await decideInMock(PENDING, 'approve', { confirmed: true, version: data.version })
    }
    return { state, reads, approve, clear: () => get.mockClear() }
  }

  const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
  /** Polls until the release has been read `n` times. */
  async function readsReach(reads: () => number, n: number, step = AUTHOR_POLL_MS) {
    for (let i = 0; i < 4 && reads() < n; i += 1) await tick(step)
    await tick(50)
    expect(reads()).toBe(n)
  }

  it('reads again after a failed read', async () => {
    const sheet = await waitingSheet()
    await sheet.approve()
    sheet.clear()
    sheet.state.failures = 1
    await readsReach(sheet.reads, 1)
    expect(heading('Pending approval')).toBeTruthy()
    await readsReach(sheet.reads, 2)
    expect(heading('Released to the wire')).toBeTruthy()
  })

  it('waits out reads that land between the decision and the publish', async () => {
    const sheet = await waitingSheet()
    setApprovalMockPublish('deferred')
    await sheet.approve()
    sheet.clear()
    await readsReach(sheet.reads, 1)
    expect(heading('Pending approval')).toBeTruthy()
    await readsReach(sheet.reads, 2)
    expect(heading('Pending approval')).toBeTruthy()
    completeApprovalMockPublish()
    await readsReach(sheet.reads, 3)
    expect(heading('Released to the wire')).toBeTruthy()
  })

  it('adopts a publish that lands a minute later, having said it was waiting', async () => {
    const sheet = await waitingSheet()
    setApprovalMockPublish('deferred')
    await sheet.approve()
    sheet.clear()
    for (const n of [1, 2, 3]) await readsReach(sheet.reads, n)
    expect(heading('Pending approval')).toBeNull()
    expect(note()).toContain('Waiting for it to publish')
    expect(note()).not.toContain('not released')
    await tick(SLOW_POLL_MS)
    completeApprovalMockPublish()
    await tick(SLOW_POLL_MS)
    await tick(50)
    expect(heading('Released to the wire')).toBeTruthy()
    expect(note()).toBe('')
  })

  it('calls a refused publish not released only after about five minutes, then stops', async () => {
    const sheet = await waitingSheet()
    setApprovalMockPublish('refused')
    await expect(sheet.approve()).rejects.toMatchObject({ response: { status: 409 } })
    sheet.clear()
    for (const n of [1, 2, 3]) await readsReach(sheet.reads, n)
    // Slower now: a fast interval brings no read.
    await tick(AUTHOR_POLL_MS)
    expect(sheet.reads()).toBe(3)
    expect(note()).toContain('Waiting for it to publish')
    for (let i = 0; i < SLOW_READS; i += 1) await tick(SLOW_POLL_MS)
    await tick(50)
    expect(sheet.reads()).toBe(APPROVED_GRACE_READS + SLOW_READS)
    expect(note()).toContain('but not released')
    await tick(SLOW_POLL_MS * 3)
    expect(sheet.reads()).toBe(APPROVED_GRACE_READS + SLOW_READS)
    // The identical republish needs no new approval.
    setApprovalMockPublish('ok')
    const config = { adapter: pressMockAdapter }
    const { data } = await api.get<{ version: number }>(URL, config)
    const answer = await api.post(`${URL}/publish`,
      { confirmed: true, version: data.version }, config)
    expect(answer.status).toBe(200)
  })

  const approveElsewhere = async () => {
    const { data } = await api.get<{ version: number }>(URL, { adapter: pressMockAdapter })
    await decideInMock(PENDING, 'approve', { confirmed: true, version: data.version })
  }

  it('never puts the followed copy over a sheet that differs: it asks (re-review F7)', async () => {
    const { client } = mountAt(`/press/compose/${PENDING}`)
    await screen.findByRole('heading', { name: 'Pending approval' })
    await approveElsewhere()
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      const response = await real<Record<string, unknown>>(url, config)
      return url === `/press/releases/${PENDING}`
        ? { ...response, data: { ...response.data, headline: 'Edited by staff' } } as never
        : response as never
    })
    await act(() => client.invalidateQueries({ queryKey: ['press', 'ex-1', 'audit'] }))
    expect(await screen.findByTestId('conflict-prompt')).toBeTruthy()
    expect((screen.getByRole('textbox', { name: 'Headline' }) as HTMLTextAreaElement).value)
      .toBe(MOCK_PENDING_RELEASE_AUTHOR.headline)
  })
})

describe('after acknowledging (re-review W-001)', () => {
  it('keeps focus on the release and drops the old refusal', async () => {
    const reads = reviewReads()
    vi.spyOn(api, 'post').mockImplementation(async () => {
      reads.patch = data => ({
        ...data, approval: { ...data.approval, approvalId: 'second-request' },
      })
      throw axiosError(409, {
        detail: 'This release was resubmitted since you opened it. Review it again.',
      })
    })
    review()
    await userEvent.click(await approveButton())
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Approve & release' }))
    const acknowledge = await screen.findByRole('button', { name: 'I have read the changes' })
    await userEvent.click(acknowledge)
    await approveButton()
    await act(async () => {})
    expect(document.activeElement).toBe(screen.getByTestId('review-paper'))
    expect(screen.queryByTestId('review-problem')).toBeNull()
  })
})

describe('the inbox poll (load)', () => {
  const inboxReads = (get: MockInstance<typeof api.get>) =>
    get.mock.calls.filter(call => call[0] === '/press/approvals').length
  const fakeTimers = () => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
      shouldAdvanceTime: true,
    })
    vi.setSystemTime(Date.parse('2031-01-01T00:00:00Z'))
  }
  const intervals = (n: number) => act(() => vi.advanceTimersByTimeAsync(DESK_POLL_MS * n))

  /** The channel under a client with the PRODUCTION query defaults (no focus refetch, 60 s). */
  function mountLikeProduction() {
    const defaults = productionClient.getDefaultOptions()
    const client = new QueryClient({
      defaultOptions: { ...defaults, queries: { ...defaults.queries, retry: false } },
    })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/press/compose']}>
          <Routes><Route path="/press/*" element={<PressChannel />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }
  const refocus = () => act(async () => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  })

  it('asks a non-approver rarely, and finds them made an approver', async () => {
    setApprovalMockViewer({ approver: false })
    fakeTimers()
    const get = vi.spyOn(api, 'get')
    mountLikeProduction()
    await screen.findByTestId('release-sheet')
    await intervals(3)
    expect(inboxReads(get)).toBe(1)
    setApprovalMockViewer({ approver: true })
    // Up to the slow re-check, and no further.
    await act(() => vi.advanceTimersByTimeAsync(
      NON_APPROVER_RECHECK_MS - 3 * DESK_POLL_MS + 1_000,
    ))
    expect(await screen.findByRole('link', { name: 'Approvals (1)' })).toBeTruthy()
    const found = inboxReads(get)
    expect(found).toBe(2)
    await intervals(1)
    await intervals(1)
    expect(inboxReads(get)).toBeGreaterThanOrEqual(found + 2)
  })

  it('re-checks a non-approver on window focus', async () => {
    setApprovalMockViewer({ approver: false })
    fakeTimers()
    const get = vi.spyOn(api, 'get')
    mountLikeProduction()
    await screen.findByTestId('release-sheet')
    await intervals(1)
    await refocus()
    await intervals(1)
    expect(inboxReads(get)).toBe(2)
    focusManager.setFocused(undefined)
  })

  it('does not re-read a fresh approver answer on a tab flip', async () => {
    fakeTimers()
    const get = vi.spyOn(api, 'get')
    mountLikeProduction()
    await screen.findByRole('link', { name: 'Approvals (1)' })
    const before = inboxReads(get)
    await refocus()
    await act(async () => {})
    expect(inboxReads(get)).toBe(before)
    focusManager.setFocused(undefined)
  })

  it('keeps polling for an approver', async () => {
    fakeTimers()
    const get = vi.spyOn(api, 'get')
    mountAt('/press/compose')
    await screen.findByRole('link', { name: 'Approvals (1)' })
    const before = inboxReads(get)
    await intervals(1)
    await intervals(1)
    expect(inboxReads(get)).toBeGreaterThanOrEqual(before + 2)
  })
})

describe('guards fail closed', () => {
  it('rejects out-of-shape bodies', () => {
    expect(isApprovalInbox({ pending: [] })).toBe(false)
    expect(isApprovalInbox({ pending: [], notices: [] })).toBe(false)
    expect(isApprovalInbox({ pending: [{ approvalId: 'a' }], notices: [] })).toBe(false)
    expect(isApprovalDetail({ approval: null })).toBe(false)
    expect(isAuditTrail([{ id: 'a', kind: 'deleted' }])).toBe(false)
  })
})

describe('accessibility (axe)', () => {
  it.each([
    ['inbox', '/press/approvals', 'approval-row'],
    ['review', `/press/approvals/${PENDING}`, 'review-paper'],
    ['composer with the banner', `/press/compose/${RETURNED}`, 'returned-banner'],
    ['desk', '/press/compose', 'approvals-desk'],
  ])('%s', async (_, path, testId) => {
    const { container } = mountAt(path)
    await screen.findByTestId(testId)
    expect(await seriousAxeViolations(container)).toEqual([])
  }, 30_000)

  it('the confirm dialog', async () => {
    review()
    await userEvent.click(await approveButton())
    expect(await seriousAxeViolations(document.body)).toEqual([])
  }, 30_000)
})

describe('the PDF on the review (the approver can download it)', () => {
  const DOCUMENT = {
    mediaId: MOCK_RELEASE_DOCUMENT_MEDIA.id,
    fileName: 'dock-road-closure.pdf',
    sizeBytes: 184_320,
  }
  const VISIBLE = `Download PDF: ${DOCUMENT.fileName} (${formatBytes(DOCUMENT.sizeBytes)})`

  /** The pending release with a PDF, its media entry carrying `url` (or no media entry at all). */
  const withDocument = (url: string | null) => (data: ReviewBody) => {
    const release = data.release as { payload: object, media: readonly object[] }
    return {
      ...data,
      release: {
        ...release,
        payload: { ...release.payload, document: DOCUMENT },
        media: url === null
          ? release.media
          : [...release.media, { ...MOCK_RELEASE_DOCUMENT_MEDIA, url }],
      },
    }
  }

  it('links the PDF to its signed URL, named by its own visible text, in a new tab', async () => {
    reviewReads().patch = withDocument(MOCK_RELEASE_DOCUMENT_MEDIA.url)
    review()
    const paper = within(await screen.findByTestId('review-paper'))
    const link = await paper.findByRole('link', { name: VISIBLE })
    expect(link.getAttribute('href')).toBe(MOCK_RELEASE_DOCUMENT_MEDIA.url)
    // WCAG 2.5.3: no aria-label, so the accessible name IS the visible text.
    expect(link.hasAttribute('aria-label')).toBe(false)
    expect(link.textContent).toBe(VISIBLE)
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toContain('noopener')
    expect(link.getAttribute('download')).toBe(DOCUMENT.fileName)
    expect(document.getElementById(link.getAttribute('aria-describedby') ?? '')?.textContent)
      .toBe('(opens in a new tab)')
    expect(paper.queryByText(/^Attachment:/)).toBeNull()
  })

  it('is reachable with the keyboard', async () => {
    reviewReads().patch = withDocument(MOCK_RELEASE_DOCUMENT_MEDIA.url)
    review()
    const link = await screen.findByRole('link', { name: VISIBLE })
    // Tab from the release paper (focusable, tabIndex -1) reaches the link next.
    act(() => screen.getByTestId('review-paper').focus())
    await userEvent.tab()
    expect(document.activeElement).toBe(link)
  })

  it.each([
    ['there is no media entry for it', null],
    ['its URL is unsafe', 'javascript:alert(1)'],
    // safeDocumentHref has no host rule: the URL is server-generated (a SAS read URL on the media
    // storage account, an origin the frontend is not configured with), so https to any host is
    // accepted; plain http is not.
    ['its URL is plain http', 'http://files.example/plan.pdf'],
  ])('falls back to the name and size when %s', async (_, url) => {
    reviewReads().patch = withDocument(url)
    review()
    const attachment = await screen.findByTestId('review-attachment')
    expect(attachment.textContent)
      .toBe(`Attachment: ${DOCUMENT.fileName} (${formatBytes(DOCUMENT.sizeBytes)})`)
    expect(within(attachment).queryByRole('link')).toBeNull()
  })

  it('has no serious axe violation with the link', async () => {
    reviewReads().patch = withDocument(MOCK_RELEASE_DOCUMENT_MEDIA.url)
    review()
    await screen.findByRole('link', { name: VISIBLE })
    expect(await seriousAxeViolations(document.body)).toEqual([])
  }, 30_000)
})

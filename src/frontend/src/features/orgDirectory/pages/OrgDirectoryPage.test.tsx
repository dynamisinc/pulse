/**
 * OrgDirectoryPage tests (story 19, #574): table content, search and paging, each action with its
 * confirm dialog and error mapping, refetch after mutation, self-disable, self-revoke warning,
 * success announcements in a polite status region (W-003), reset-link availability with a visible
 * reason (S3), and role gating via `can('manageOrgPeople')`. The service is mocked; the session is
 * the role-selectable stub.
 */
import type { ReactNode } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@mui/material/styles'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import { resetStubSession, setStubSession, stubbedSession } from '@/core/auth/rolePermissions.testUtils'
import { OrgDirectoryPage } from './OrgDirectoryPage'
import {
  deleteOrgPerson,
  inviteExistingOrgPerson,
  inviteOrgPerson,
  issuePasswordResetLink,
  listOrgPeople,
  OrgPeopleError,
  updateOrgPerson,
  updateOrgPersonEmail,
  updateOrgPersonName,
} from '../services/orgPeopleService'
import type { OrgPeoplePage, OrgPerson } from '../types'

vi.mock('@/core/auth/session', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/session')>()),
  useOptionalSession: (await import('@/core/auth/rolePermissions.testUtils')).stubbedSession,
}))

vi.mock('../services/orgPeopleService', async importOriginal => ({
  ...(await importOriginal<typeof import('../services/orgPeopleService')>()),
  listOrgPeople: vi.fn(),
  deleteOrgPerson: vi.fn(),
  updateOrgPerson: vi.fn(),
  updateOrgPersonName: vi.fn(),
  updateOrgPersonEmail: vi.fn(),
  issuePasswordResetLink: vi.fn(),
  inviteOrgPerson: vi.fn(),
  inviteExistingOrgPerson: vi.fn(),
}))

const person = (over: Partial<OrgPerson>): OrgPerson => ({
  id: 'p-1',
  displayName: 'Ada Admin',
  email: 'ada@example.org',
  orgRole: null,
  disabled: false,
  disabledAt: null,
  lockedOutUntil: null,
  hasPassword: true,
  waitingForAccess: false,
  enrollments: [],
  ...over,
})

const ADMIN = person({ id: 'p-admin', displayName: 'Ada Admin', orgRole: 'orgAdmin' })
const DISABLED = person({ id: 'p-dis', displayName: 'Dan Disabled', disabled: true, disabledAt: '2026-10-01T00:00:00Z' })
const LOCKED = person({
  id: 'p-lock',
  displayName: 'Lia Locked',
  lockedOutUntil: '2026-10-19T12:00:00Z',
  enrollments: [
    { exerciseId: 'e1', exerciseName: 'Coastal Surge', role: 'controller', isLead: true },
    { exerciseId: 'e2', exerciseName: 'Harbor', role: 'evaluator', isLead: false },
  ],
})
const PLAIN = person({ id: 'p-plain', displayName: 'Pat Plain', email: null })

const page = (items: OrgPerson[], over: Partial<OrgPeoplePage> = {}): OrgPeoplePage => ({
  items, page: 1, pageSize: 25, total: items.length, ...over,
})

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={cobraTheme}>{children}</ThemeProvider>
      </QueryClientProvider>
    )
  }
  return render(<OrgDirectoryPage />, { wrapper: Wrapper })
}

beforeEach(() => {
  vi.resetAllMocks()
  resetStubSession()
  setStubSession({ role: 'orgAdmin' })
  vi.mocked(listOrgPeople).mockResolvedValue(page([ADMIN, DISABLED, LOCKED, PLAIN]))
})

describe('role gating', () => {
  it.each(['planner', 'controller', 'evaluator'] as const)('%s never sees the directory and makes no request', role => {
    setStubSession({ role })
    renderPage()
    expect(screen.getByTestId('org-directory-denied')).toBeTruthy()
    expect(screen.queryByTestId('org-people-table')).toBeNull()
    expect(listOrgPeople).not.toHaveBeenCalled()
  })

  it('no session sees nothing', () => {
    setStubSession({ role: undefined })
    renderPage()
    expect(screen.getByTestId('org-directory-denied')).toBeTruthy()
    expect(listOrgPeople).not.toHaveBeenCalled()
  })
})

describe('table', () => {
  it('says in words who waits for access, and what to do', async () => {
    vi.mocked(listOrgPeople).mockResolvedValue({
      items: [person({ id: 'p-new', displayName: 'Nia New', waitingForAccess: true })],
      page: 1, pageSize: 25, total: 1,
    })
    renderPage()
    const row = within(await screen.findByTestId('org-person-p-new'))
    expect(row.getByTestId('badge-waiting').textContent).toBe('Waiting for access')
    expect(row.getByText(/make them an admin/)).toBeTruthy()
    expect(row.queryByText('Active')).toBeNull()
  })

  it('marks someone who has not accepted the invitation yet (#1131)', async () => {
    vi.mocked(listOrgPeople).mockResolvedValue(page([{ ...PLAIN, invited: true }, ADMIN]))
    renderPage()
    await screen.findByTestId('org-people-table')
    expect(within(screen.getByTestId('org-person-p-plain')).getByTestId('badge-invited')).toHaveTextContent('Invited')
    expect(within(screen.getByTestId('org-person-p-admin')).queryByTestId('badge-invited')).toBeNull()
  })

  it('shows name, email, badges with text, and the enrollment summary', async () => {
    renderPage()
    await screen.findByTestId('org-people-table')
    const admin = within(screen.getByTestId('org-person-p-admin'))
    expect(admin.getByText('ada@example.org')).toBeTruthy()
    expect(admin.getByTestId('badge-org-admin').textContent).toBe('Org admin')
    expect(within(screen.getByTestId('org-person-p-dis')).getByTestId('badge-disabled').textContent).toBe('Disabled')
    const locked = within(screen.getByTestId('org-person-p-lock'))
    expect(locked.getByTestId('badge-locked-out').textContent).toBe('Locked out')
    expect(locked.getByText(/Coastal Surge: controller/).textContent).toContain('(lead)')
    expect(locked.getByText(/Harbor: evaluator/).textContent).not.toContain('(lead)')
    expect(within(screen.getByTestId('org-person-p-plain')).getByText('No email')).toBeTruthy()
    expect(screen.getByTestId('org-people-status').textContent).toContain('4 people')
  })

  it('shows an empty state', async () => {
    vi.mocked(listOrgPeople).mockResolvedValue(page([]))
    renderPage()
    expect(await screen.findByTestId('org-people-empty')).toBeTruthy()
  })

  it('announces a load failure in an alert', async () => {
    vi.mocked(listOrgPeople).mockRejectedValue(new OrgPeopleError('x', { status: 500 }))
    renderPage()
    expect((await screen.findByTestId('org-people-error')).getAttribute('role')).toBe('alert')
  })
})

describe('search and paging', () => {
  it('submits a trimmed search and returns to page 1', async () => {
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.change(screen.getByLabelText('Search by name or email'), { target: { value: '  lia ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() =>
      expect(listOrgPeople).toHaveBeenLastCalledWith({ search: 'lia', page: 1, pageSize: 25 }))
  })

  it('pages with Next and Previous', async () => {
    vi.mocked(listOrgPeople).mockResolvedValue(page([ADMIN], { total: 60 }))
    renderPage()
    await screen.findByTestId('org-people-table')
    expect(screen.getByTestId('org-people-status').textContent).toContain('Page 1 of 3')
    expect((screen.getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() =>
      expect(listOrgPeople).toHaveBeenLastCalledWith({ search: '', page: 2, pageSize: 25 }))
    fireEvent.click(await screen.findByRole('button', { name: 'Previous' }))
    await waitFor(() => expect(listOrgPeople).toHaveBeenLastCalledWith({ search: '', page: 1, pageSize: 25 }))
  })
})

describe('actions', () => {
  it('grants org admin after confirm, then refetches', async () => {
    vi.mocked(updateOrgPerson).mockResolvedValue(PLAIN)
    renderPage()
    await screen.findByTestId('org-people-table')
    const calls = vi.mocked(listOrgPeople).mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Make org admin Pat Plain' }))
    expect(screen.getByTestId('person-action-name').textContent).toBe('Pat Plain')
    expect(updateOrgPerson).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('person-action-confirm'))
    await waitFor(() => expect(updateOrgPerson).toHaveBeenCalledWith('p-plain', { isOrgAdmin: true }))
    await waitFor(() => expect(vi.mocked(listOrgPeople).mock.calls.length).toBeGreaterThan(calls))
    await waitFor(() => expect(screen.queryByTestId('person-action-dialog')).toBeNull())
    const announced = screen.getByTestId('org-people-action-status')
    expect(announced.getAttribute('role')).toBe('status')
    expect(announced.getAttribute('aria-live')).toBe('polite')
    expect(announced.textContent).toBe('Pat Plain is now an org admin.')
  })

  it('revokes org admin', async () => {
    vi.mocked(updateOrgPerson).mockResolvedValue(ADMIN)
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Remove org admin from Ada Admin' }))
    fireEvent.click(screen.getByTestId('person-action-confirm'))
    await waitFor(() => expect(updateOrgPerson).toHaveBeenCalledWith('p-admin', { isOrgAdmin: false }))
    await waitFor(() =>
      expect(screen.getByTestId('org-people-action-status').textContent).toBe('Ada Admin is no longer an org admin.'))
  })

  it('maps 409 last-org-admin into an alert with the dialog kept open and the list refetched', async () => {
    vi.mocked(updateOrgPerson).mockRejectedValue(new OrgPeopleError('x', { status: 409, code: 'last-org-admin' }))
    renderPage()
    await screen.findByTestId('org-people-table')
    const calls = vi.mocked(listOrgPeople).mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Remove org admin from Ada Admin' }))
    fireEvent.click(screen.getByTestId('person-action-confirm'))
    const alert = await screen.findByTestId('person-action-error')
    await waitFor(() => expect(alert.textContent).toContain('at least one enabled admin'))
    expect(alert.getAttribute('role')).toBe('alert')
    expect(alert.querySelector('svg')).not.toBeNull()
    expect(screen.getByTestId('person-action-dialog')).toBeTruthy()
    await waitFor(() => expect(vi.mocked(listOrgPeople).mock.calls.length).toBeGreaterThan(calls))
    // A failure announces no success.
    expect(screen.getByTestId('org-people-action-status').textContent).toBe('')
  })

  it('disables and enables', async () => {
    vi.mocked(updateOrgPerson).mockResolvedValue(PLAIN)
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Disable Pat Plain' }))
    fireEvent.click(screen.getByTestId('person-action-confirm'))
    await waitFor(() => expect(updateOrgPerson).toHaveBeenCalledWith('p-plain', { disabled: true }))
    await waitFor(() => expect(screen.queryByTestId('person-action-dialog')).toBeNull())
    expect(screen.getByTestId('org-people-action-status').textContent).toBe('Pat Plain was disabled.')
    fireEvent.click(screen.getByRole('button', { name: 'Enable Dan Disabled' }))
    fireEvent.click(screen.getByTestId('person-action-confirm'))
    await waitFor(() => expect(updateOrgPerson).toHaveBeenCalledWith('p-dis', { disabled: false }))
    await waitFor(() =>
      expect(screen.getByTestId('org-people-action-status').textContent).toBe('Dan Disabled was enabled.'))
  })

  it('Cancel makes no call', async () => {
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Disable Pat Plain' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByTestId('person-action-dialog')).toBeNull())
    expect(updateOrgPerson).not.toHaveBeenCalled()
  })

  it('does not offer Disable on the caller\'s own row, and still maps cannot-disable-self', async () => {
    // the stub session's personId
    const { stubbedSession } = await import('@/core/auth/rolePermissions.testUtils')
    const selfId = stubbedSession()?.personId
    // Fail loudly if the shared stub ever loses its personId, rather than skipping the self check.
    expect(selfId).toBeTruthy()
    const self = person({ id: selfId as string, displayName: 'Sam Self' })
    vi.mocked(listOrgPeople).mockResolvedValue(page([self, PLAIN]))
    renderPage()
    await screen.findByTestId('org-people-table')
    expect(screen.queryByRole('button', { name: 'Disable Sam Self' })).toBeNull()
    expect(screen.getByText('Sam Self (you)')).toBeTruthy()
    vi.mocked(updateOrgPerson).mockRejectedValue(new OrgPeopleError('x', { status: 409, code: 'cannot-disable-self' }))
    fireEvent.click(screen.getByRole('button', { name: 'Disable Pat Plain' }))
    fireEvent.click(screen.getByTestId('person-action-confirm'))
    await waitFor(() =>
      expect(screen.getByTestId('person-action-error').textContent).toContain('cannot disable your own'))
  })

  it('creates a reset link, shows it and copies it', async () => {
    vi.mocked(issuePasswordResetLink).mockResolvedValue({
      resetUrl: 'https://app.example/staff/reset#token=abc',
      emailed: false,
    })
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Copy password-reset link for Pat Plain' }))
    fireEvent.click(screen.getByTestId('person-action-confirm'))
    expect((await screen.findByTestId('reset-link')).textContent).toBe('https://app.example/staff/reset#token=abc')
    expect(issuePasswordResetLink).toHaveBeenCalledWith('p-plain')
    // Announced on the page AND inside the modal (which hides the page from assistive tech).
    expect(screen.getByTestId('org-people-action-status').textContent).toBe('Reset link created for Pat Plain.')
    expect(screen.getByTestId('copy-status').textContent).toBe('Reset link created for Pat Plain.')
    expect(screen.getByTestId('copy-status').getAttribute('role')).toBe('status')
    fireEvent.click(screen.getByTestId('copy-reset-link'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://app.example/staff/reset#token=abc'))
    await waitFor(() => expect(screen.getByTestId('copy-status').textContent).toContain('copied'))
  })

  it('with email on, says the reset link was emailed to the address and shows no link (#895)', async () => {
    vi.mocked(listOrgPeople).mockResolvedValue(page([{ ...PLAIN, email: 'pat@lantern.example' }, ADMIN]))
    vi.mocked(issuePasswordResetLink).mockResolvedValue({ resetUrl: null, emailed: true })
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Copy password-reset link for Pat Plain' }))
    fireEvent.click(screen.getByTestId('person-action-confirm'))
    const emailed = await screen.findByTestId('reset-emailed')
    expect(emailed.textContent).toContain('emailed to pat@lantern.example')
    expect(screen.queryByTestId('reset-link')).toBeNull()
    expect(screen.queryByTestId('person-action-confirm')).toBeNull()
    expect(screen.getByTestId('org-people-action-status').textContent).toBe('Reset link emailed to Pat Plain.')
    expect(screen.getByTestId('copy-status').textContent).toBe('Reset link emailed to Pat Plain.')
  })

  it('with email on and an unconfirmed send, shows no link and offers Try again (#895)', async () => {
    vi.mocked(listOrgPeople).mockResolvedValue(page([{ ...PLAIN, email: 'pat@lantern.example' }, ADMIN]))
    vi.mocked(issuePasswordResetLink).mockResolvedValue({ resetUrl: null, emailed: false })
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Copy password-reset link for Pat Plain' }))
    fireEvent.click(screen.getByTestId('person-action-confirm'))
    expect((await screen.findByTestId('reset-email-not-confirmed')).textContent).toContain('Try again')
    expect(screen.queryByTestId('reset-link')).toBeNull()
    expect(screen.getByTestId('org-people-action-status').textContent).toBe('')
    vi.mocked(issuePasswordResetLink).mockResolvedValue({ resetUrl: null, emailed: true })
    const retry = screen.getByTestId('person-action-confirm')
    expect(retry.textContent).toBe('Try again')
    fireEvent.click(retry)
    await screen.findByTestId('reset-emailed')
    expect(issuePasswordResetLink).toHaveBeenCalledTimes(2)
  })

  it('with email on and no email on file, says the link cannot be emailed (#895)', async () => {
    vi.mocked(issuePasswordResetLink).mockResolvedValue({ resetUrl: null, emailed: false })
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Copy password-reset link for Pat Plain' }))
    fireEvent.click(screen.getByTestId('person-action-confirm'))
    expect((await screen.findByTestId('reset-email-not-confirmed')).textContent).toContain('no email address')
    expect(screen.queryByTestId('person-action-confirm')).toBeNull()
  })

  it('maps 409 person-has-no-email on the reset link (email on, no address) (#895)', async () => {
    vi.mocked(issuePasswordResetLink).mockRejectedValue(
      new OrgPeopleError('x', { status: 409, code: 'person-has-no-email' }))
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Copy password-reset link for Pat Plain' }))
    fireEvent.click(screen.getByTestId('person-action-confirm'))
    await waitFor(() =>
      expect(screen.getByTestId('person-action-error').textContent).toContain('no email address'))
    expect(screen.queryByTestId('reset-link')).toBeNull()
  })

  it('disables Reset link on org-admin and disabled rows with a visible text reason', async () => {
    renderPage()
    await screen.findByTestId('org-people-table')
    const adminReset = screen.getByRole('button', { name: 'Copy password-reset link for Ada Admin' })
    expect((adminReset as HTMLButtonElement).disabled).toBe(true)
    const adminReason = within(screen.getByTestId('org-person-p-admin')).getByTestId('reset-unavailable-reason')
    expect(adminReason.textContent).toContain('org admins')
    expect(adminReset.getAttribute('aria-describedby')).toBe(adminReason.id)
    const disabledReset = screen.getByRole('button', { name: 'Copy password-reset link for Dan Disabled' })
    expect((disabledReset as HTMLButtonElement).disabled).toBe(true)
    expect(within(screen.getByTestId('org-person-p-dis')).getByTestId('reset-unavailable-reason').textContent)
      .toContain('enable them first')
    const plainReset = screen.getByRole('button', { name: 'Copy password-reset link for Pat Plain' })
    expect((plainReset as HTMLButtonElement).disabled).toBe(false)
    expect(within(screen.getByTestId('org-person-p-plain')).queryByTestId('reset-unavailable-reason')).toBeNull()
  })

  it('still maps 409 target-is-org-admin on the reset link (a stale row)', async () => {
    vi.mocked(issuePasswordResetLink).mockRejectedValue(
      new OrgPeopleError('x', { status: 409, code: 'target-is-org-admin' }))
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Copy password-reset link for Pat Plain' }))
    fireEvent.click(screen.getByTestId('person-action-confirm'))
    await waitFor(() =>
      expect(screen.getByTestId('person-action-error').textContent).toContain('another organization admin'))
    expect(screen.queryByTestId('reset-link')).toBeNull()
    expect(screen.getByTestId('org-people-action-status').textContent).toBe('')
  })

  it('warns that removing your own org admin signs you out of the organization view', async () => {
    const { stubbedSession } = await import('@/core/auth/rolePermissions.testUtils')
    const selfId = stubbedSession()?.personId
    expect(selfId).toBeTruthy()
    const self = person({ id: selfId as string, displayName: 'Sam Self', orgRole: 'orgAdmin' })
    vi.mocked(listOrgPeople).mockResolvedValue(page([self, ADMIN]))
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Remove org admin from Sam Self' }))
    expect(screen.getByTestId('person-action-self-note').textContent)
      .toBe('You will be signed out of the organization view.')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByTestId('person-action-dialog')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Remove org admin from Ada Admin' }))
    expect(screen.queryByTestId('person-action-self-note')).toBeNull()
  })

  it('explains a 409 person-has-no-password on Make admin, in an alert with an icon (#848)', async () => {
    vi.mocked(updateOrgPerson).mockRejectedValue(
      new OrgPeopleError('x', { status: 409, code: 'person-has-no-password' }))
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Make org admin Pat Plain' }))
    fireEvent.click(screen.getByTestId('person-action-confirm'))
    const alert = await screen.findByTestId('person-action-error')
    await waitFor(() => expect(alert.textContent).toContain('has not set a password yet'))
    expect(alert.textContent).toContain('invite link')
    expect(alert.textContent).toContain('Nothing was changed.')
    expect(alert.getAttribute('role')).toBe('alert')
    expect(alert.querySelector('svg')).not.toBeNull()
    expect(screen.getByTestId('person-action-dialog')).toBeTruthy()
    expect(screen.getByTestId('org-people-action-status').textContent).toBe('')
  })

  it('maps a 404 to the person-gone message', async () => {
    vi.mocked(updateOrgPerson).mockRejectedValue(new OrgPeopleError('x', { status: 404 }))
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Disable Pat Plain' }))
    fireEvent.click(screen.getByTestId('person-action-confirm'))
    await waitFor(() =>
      expect(screen.getByTestId('person-action-error').textContent).toContain('no longer in your organization'))
  })
})

describe('invite person', () => {
  const INVITE = 'https://app.example/staff/invite#token=zzz'

  async function openDialog() {
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Invite person' }))
    return screen.findByTestId('invite-person-dialog')
  }

  function fill(email: string, name: string) {
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: email } })
    fireEvent.change(screen.getByLabelText(/^Display name/), { target: { value: name } })
    fireEvent.click(screen.getByTestId('invite-submit'))
  }

  it('creates an invite, shows the link once, copies it and refetches the list', async () => {
    vi.mocked(inviteOrgPerson).mockResolvedValue({
      personId: 'p-new', inviteUrl: INVITE, emailed: false, created: true,
    })
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await openDialog()
    const callsBefore = vi.mocked(listOrgPeople).mock.calls.length
    fill(' new@example.org ', ' Nina New ')
    expect((await screen.findByTestId('invite-link')).textContent).toBe(INVITE)
    expect(inviteOrgPerson).toHaveBeenCalledWith({ email: 'new@example.org', displayName: 'Nina New' })
    expect(screen.getByTestId('invite-link-panel').textContent).toContain('shown once')
    expect(screen.getByTestId('invite-status').getAttribute('role')).toBe('status')
    expect(screen.getByTestId('invite-status').textContent).toBe('Invite link created for Nina New.')
    expect(screen.getByTestId('org-people-action-status').textContent).toBe('Invite link created for Nina New.')
    await waitFor(() =>
      expect(vi.mocked(listOrgPeople).mock.calls.length).toBeGreaterThan(callsBefore))
    fireEvent.click(screen.getByTestId('copy-invite-link'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(INVITE))
    await waitFor(() => expect(screen.getByTestId('invite-status').textContent).toContain('copied'))
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByTestId('invite-person-dialog')).toBeNull())
    expect(screen.queryByText(INVITE)).toBeNull()
  })

  it('re-inviting an existing person with a mailer shows no link and says where it was emailed (#862)', async () => {
    vi.mocked(inviteOrgPerson).mockResolvedValue({
      personId: 'p-old', inviteUrl: null, emailed: true, created: false,
    })
    await openDialog()
    fill('old@example.org', 'Olga Old')
    await waitFor(() =>
      expect(screen.getByTestId('invite-result').textContent).toContain('emailed to old@example.org'))
    expect(screen.queryByTestId('invite-link-panel')).toBeNull()
    expect(screen.getByTestId('org-people-action-status').textContent).toBe('Invite emailed to Olga Old.')
  })

  it('validates email and display name before calling the server', async () => {
    await openDialog()
    fill('not-an-email', 'Nina')
    expect(screen.getByTestId('invite-error').textContent).toContain('valid email')
    fill('nina@example.org', '   ')
    expect(screen.getByTestId('invite-error').textContent).toContain('display name')
    expect(inviteOrgPerson).not.toHaveBeenCalled()
  })

  it.each([
    [400, 'invalid-email', 'valid email'],
    [400, 'invalid-display-name', 'display name'],
    [409, 'already-active', 'already has a password'],
    [409, 'person-disabled', 'disabled'],
    [409, 'target-is-org-admin', 'another organization admin'],
    [503, 'invite-link-unavailable', 'no sign-in address'],
    [500, undefined, 'Something went wrong'],
  ] as const)('maps %s %s to plain copy and keeps the form', async (status, code, text) => {
    vi.mocked(inviteOrgPerson).mockRejectedValue(new OrgPeopleError('x', { status, code }))
    await openDialog()
    fill('nina@example.org', 'Nina')
    await waitFor(() => expect(screen.getByTestId('invite-error').textContent).toContain(text))
    expect(screen.getByTestId('invite-error').getAttribute('role')).toBe('alert')
    expect(screen.queryByTestId('invite-link')).toBeNull()
    expect(screen.getByLabelText(/^Email/)).toBeTruthy()
  })
})

describe('invite this person (#849)', () => {
  const INVITE = 'https://app.example/staff/invite#token=legacy'
  const LEGACY = person({
    id: 'p-legacy',
    displayName: 'Leo Legacy',
    email: null,
    hasPassword: false,
    enrollments: [{ exerciseId: 'e1', exerciseName: 'Coastal Surge', role: 'controller', isLead: false }],
  })
  const INVITEE = person({
    id: 'p-invitee', displayName: 'Ivy Invitee', email: 'ivy@example.org', hasPassword: false,
  })
  const LEGACY_DISABLED = person({
    id: 'p-ld', displayName: 'Dee Disabled', email: null, hasPassword: false, disabled: true,
  })
  const LEGACY_ADMIN = person({
    id: 'p-la', displayName: 'Al Admin', email: null, hasPassword: false, orgRole: 'orgAdmin',
  })

  beforeEach(() => {
    vi.mocked(listOrgPeople).mockResolvedValue(
      page([ADMIN, PLAIN, LEGACY, INVITEE, LEGACY_DISABLED, LEGACY_ADMIN]))
  })

  it('offers Invite only to a no-email, no-password row that is neither disabled nor an admin', async () => {
    renderPage()
    await screen.findByTestId('org-people-table')
    expect(screen.getByRole('button', { name: 'Invite Leo Legacy' })).toBeTruthy()
    // No email but a password (allowlist-free sign-in already works): no invite.
    expect(screen.queryByRole('button', { name: /Invite.*Pat Plain/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Invite.*Ada Admin/ })).toBeNull()
    // The server would refuse these (person-disabled / target-is-org-admin): no button (S-004).
    expect(screen.queryByRole('button', { name: /Invite.*Dee Disabled/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Invite.*Al Admin/ })).toBeNull()
    // An email on file but no password yet: Send invite, not Invite.
    expect(screen.queryByRole('button', { name: 'Invite Ivy Invitee' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Send invite to Ivy Invitee' })).toBeTruthy()
  })

  it('asks the admin to double-check the address, which becomes the sign-in email', async () => {
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Invite Leo Legacy' }))
    expect((await screen.findByTestId('invite-check-address')).textContent)
      .toBe('Check the address carefully: it becomes Leo Legacy\'s sign-in email.')
  })

  it('resends to the stored email with no input, by id', async () => {
    vi.mocked(inviteExistingOrgPerson).mockResolvedValue({
      personId: 'p-invitee', inviteUrl: INVITE, emailed: false, created: false,
    })
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Send invite to Ivy Invitee' }))
    const dialog = await screen.findByTestId('invite-person-dialog')
    expect(within(dialog).getByRole('heading', { name: 'Send invite to Ivy Invitee' })).toBeTruthy()
    expect(within(dialog).queryByLabelText(/^Email/)).toBeNull()
    expect(dialog.textContent).toContain('ivy@example.org')
    fireEvent.click(within(dialog).getByTestId('invite-submit'))
    expect((await screen.findByTestId('invite-link')).textContent).toBe(INVITE)
    expect(inviteExistingOrgPerson).toHaveBeenCalledWith({ personId: 'p-invitee', email: 'ivy@example.org' })
  })

  it.each([
    [true, 'The invite was emailed to leo@example.org.', 'Invite emailed to Leo Legacy.'],
    [false, 'could not be sent', 'The invite email to Leo Legacy could not be sent.'],
  ] as const)('with a mailer (no link returned, emailed=%s) shows no link panel and says so', async (emailed, text, announced) => {
    vi.mocked(inviteExistingOrgPerson).mockResolvedValue({
      personId: 'p-legacy', inviteUrl: null, emailed, created: false,
    })
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Invite Leo Legacy' }))
    await screen.findByTestId('invite-person-dialog')
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'leo@example.org' } })
    fireEvent.click(screen.getByTestId('invite-submit'))
    await waitFor(() => expect(screen.getByTestId('invite-result').textContent).toContain(text))
    expect(screen.queryByTestId('invite-link-panel')).toBeNull()
    expect(screen.getByTestId('org-people-action-status').textContent).toBe(announced)
  })

  it('asks for the email only, invites that person by id, shows the link once and refetches', async () => {
    vi.mocked(inviteExistingOrgPerson).mockResolvedValue({
      personId: 'p-legacy', inviteUrl: INVITE, emailed: false, created: false,
    })
    renderPage()
    await screen.findByTestId('org-people-table')
    const callsBefore = vi.mocked(listOrgPeople).mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Invite Leo Legacy' }))
    const dialog = await screen.findByTestId('invite-person-dialog')
    expect(within(dialog).getByRole('heading', { name: 'Invite Leo Legacy' })).toBeTruthy()
    expect(within(dialog).queryByLabelText(/^Display name/)).toBeNull()
    expect(dialog.textContent).toContain('keep their exercises')
    fireEvent.change(within(dialog).getByLabelText(/^Email/), { target: { value: ' leo@example.org ' } })
    fireEvent.click(within(dialog).getByTestId('invite-submit'))
    expect((await screen.findByTestId('invite-link')).textContent).toBe(INVITE)
    expect(inviteExistingOrgPerson).toHaveBeenCalledWith({ personId: 'p-legacy', email: 'leo@example.org' })
    expect(inviteOrgPerson).not.toHaveBeenCalled()
    expect(screen.getByTestId('invite-link-panel').textContent).toContain('give it to Leo Legacy')
    expect(screen.getByTestId('invite-person-dialog').textContent).toContain('Their email is on file')
    expect(screen.getByTestId('invite-status').textContent).toBe('Invite link created for Leo Legacy.')
    expect(screen.getByTestId('org-people-action-status').textContent).toBe('Invite link created for Leo Legacy.')
    await waitFor(() =>
      expect(vi.mocked(listOrgPeople).mock.calls.length).toBeGreaterThan(callsBefore))
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByTestId('invite-person-dialog')).toBeNull())
  })

  it('validates the email before calling the server', async () => {
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Invite Leo Legacy' }))
    await screen.findByTestId('invite-person-dialog')
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'nope' } })
    fireEvent.click(screen.getByTestId('invite-submit'))
    expect(screen.getByTestId('invite-error').textContent).toContain('valid email')
    expect(inviteExistingOrgPerson).not.toHaveBeenCalled()
  })

  it.each([
    [409, 'email-in-use', 'already has this email'],
    [409, 'email-mismatch', 'different email on file'],
    [409, 'already-active', 'already has a password'],
    [404, undefined, 'no longer in your organization'],
  ] as const)('maps %s %s to plain copy in an alert with an icon', async (status, code, text) => {
    vi.mocked(inviteExistingOrgPerson).mockRejectedValue(new OrgPeopleError('x', { status, code }))
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: 'Invite Leo Legacy' }))
    await screen.findByTestId('invite-person-dialog')
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'leo@example.org' } })
    fireEvent.click(screen.getByTestId('invite-submit'))
    const alert = screen.getByTestId('invite-error')
    await waitFor(() => expect(alert.textContent).toContain(text))
    expect(alert.getAttribute('role')).toBe('alert')
    expect(alert.querySelector('svg')).not.toBeNull()
    expect(screen.queryByTestId('invite-link')).toBeNull()
  })
})

describe('edit details (#884)', () => {
  const open = async (name: string) => {
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: `Edit details for ${name}` }))
    return screen.getByTestId('edit-person-dialog')
  }
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(new RegExp(`^${label}`)), { target: { value } })
  const save = () => fireEvent.click(screen.getByTestId('edit-person-save'))
  const alertText = () => screen.getByTestId('edit-person-error').textContent ?? ''

  it('prefills both fields, focuses the name, and keeps Save disabled until something changes', async () => {
    await open('Ada Admin')
    const name = screen.getByLabelText(/^Display name/) as HTMLInputElement
    expect(name.value).toBe('Ada Admin')
    expect((screen.getByLabelText(/^Email/) as HTMLInputElement).value).toBe('ada@example.org')
    expect(document.activeElement).toBe(name)
    expect((screen.getByTestId('edit-person-save') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('dialog').textContent).toContain('signs this person out everywhere')
    expect(screen.getByRole('dialog').textContent).toContain('cancels any unused invite or reset link')
    type('Display name', 'Ada Admin 2')
    expect((screen.getByTestId('edit-person-save') as HTMLButtonElement).disabled).toBe(false)
  })

  it('validates the name and email in the alert before any request', async () => {
    await open('Dan Disabled')
    type('Display name', '   ')
    save()
    expect(alertText()).toContain('Enter a display name.')
    type('Display name', 'Dan')
    type('Email', 'not-an-email')
    save()
    expect(alertText()).toContain('valid email')
    type('Email', '')
    save()
    expect(alertText()).toContain('cannot be removed')
    type('Display name', 'x'.repeat(201))
    type('Email', 'dan@example.org')
    save()
    expect(alertText()).toContain('200 characters')
    expect(updateOrgPersonName).not.toHaveBeenCalled()
    expect(updateOrgPersonEmail).not.toHaveBeenCalled()
  })

  it('sends only the name PATCH when only the name changed, then announces and closes', async () => {
    vi.mocked(updateOrgPersonName).mockResolvedValue(PLAIN)
    await open('Dan Disabled')
    type('Display name', '  Daniel Disabled ')
    save()
    await waitFor(() => expect(updateOrgPersonName).toHaveBeenCalledWith('p-dis', 'Daniel Disabled'))
    expect(updateOrgPersonEmail).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByTestId('edit-person-dialog')).toBeNull())
    const status = screen.getByTestId('org-people-action-status')
    expect(status.getAttribute('role')).toBe('status')
    expect(status.textContent).toBe("Daniel Disabled's details were updated.")
  })

  it('sends name first then email, one PATCH each', async () => {
    vi.mocked(updateOrgPersonName).mockResolvedValue(PLAIN)
    vi.mocked(updateOrgPersonEmail).mockResolvedValue(PLAIN)
    await open('Dan Disabled')
    type('Display name', 'Dan D')
    type('Email', ' dan.d@example.org ')
    save()
    await waitFor(() => expect(updateOrgPersonEmail).toHaveBeenCalledWith('p-dis', 'dan.d@example.org'))
    expect(updateOrgPersonName).toHaveBeenCalledWith('p-dis', 'Dan D')
    const nameOrder = vi.mocked(updateOrgPersonName).mock.invocationCallOrder[0] ?? Infinity
    const emailOrder = vi.mocked(updateOrgPersonEmail).mock.invocationCallOrder[0] ?? -Infinity
    expect(nameOrder).toBeLessThan(emailOrder)
  })

  it('stops at the first failure and a retry sends only the outstanding field', async () => {
    vi.mocked(updateOrgPersonName).mockResolvedValue(PLAIN)
    vi.mocked(updateOrgPersonEmail)
      .mockRejectedValueOnce(new OrgPeopleError('x', { status: 409, code: 'email-in-use' }))
      .mockResolvedValueOnce(PLAIN)
    await open('Dan Disabled')
    type('Display name', 'Dan D')
    type('Email', 'taken@example.org')
    save()
    await waitFor(() => expect(alertText()).toContain('already has this email'))
    // review W-2: the admin is told the name already saved and only the email is outstanding
    expect(alertText()).toContain('The display name was saved. The email was not changed')
    expect(screen.getByTestId('edit-person-error').getAttribute('role')).toBe('alert')
    expect(screen.getByTestId('edit-person-error').querySelector('svg')).not.toBeNull()
    expect(screen.getByTestId('edit-person-dialog')).toBeTruthy()
    type('Email', 'free@example.org')
    save()
    await waitFor(() => expect(screen.queryByTestId('edit-person-dialog')).toBeNull())
    expect(updateOrgPersonName).toHaveBeenCalledTimes(1)
    expect(updateOrgPersonEmail).toHaveBeenLastCalledWith('p-dis', 'free@example.org')
  })

  it.each([
    [400, 'invalid-display-name', 'display name of 1 to 200'],
    [400, 'invalid-email', 'valid email'],
    [409, 'target-is-org-admin', 'another organization admin'],
    [409, 'concurrent-change', 'same time'],
    [403, undefined, 'no longer an organization admin'],
    [404, undefined, 'no longer in your organization'],
  ])('maps %s %s into the alert', async (status, code, text) => {
    vi.mocked(updateOrgPersonName).mockRejectedValue(new OrgPeopleError('x', { status, code }))
    await open('Dan Disabled')
    type('Display name', 'Dan D')
    save()
    await waitFor(() => expect(alertText()).toContain(text))
  })

  it('says "You will be signed out." only on the caller\'s own row with a changed email', async () => {
    const { stubbedSession } = await import('@/core/auth/rolePermissions.testUtils')
    const selfId = stubbedSession()?.personId
    expect(selfId).toBeTruthy()
    vi.mocked(listOrgPeople).mockResolvedValue(
      page([person({ id: selfId as string, displayName: 'Sam Self', orgRole: 'orgAdmin' }), DISABLED]))
    vi.mocked(updateOrgPersonEmail).mockResolvedValue(PLAIN)
    await open('Sam Self')
    expect(screen.queryByTestId('edit-self-signout')).toBeNull()
    type('Display name', 'Sam S')
    expect(screen.queryByTestId('edit-self-signout')).toBeNull()
    type('Email', 'sam.new@example.org')
    expect(screen.getByTestId('edit-self-signout').textContent).toBe('You will be signed out.')
    // an admin may change their own email
    expect((screen.getByLabelText(/^Email/) as HTMLInputElement).disabled).toBe(false)
  })

  it('treats a case-only email edit as no change (the server lower-cases the address)', async () => {
    await open('Ada Admin')
    // Ada is another admin, so use a non-admin row with an email: Dan
    fireEvent.click(screen.getByRole('button', { name: /^Cancel/ }))
    await waitFor(() => expect(screen.queryByTestId('edit-person-dialog')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Edit details for Dan Disabled' }))
    const current = (screen.getByLabelText(/^Email/) as HTMLInputElement).value
    expect(current).not.toBe('')
    type('Email', current.toUpperCase())
    expect((screen.getByTestId('edit-person-save') as HTMLButtonElement).disabled).toBe(true)
  })

  it('ties an invalid field to the alert and moves focus to it', async () => {
    await open('Dan Disabled')
    type('Email', 'not-an-email')
    save()
    const email = screen.getByLabelText(/^Email/) as HTMLInputElement
    const alertId = screen.getByTestId('edit-person-error').id
    expect(email.getAttribute('aria-describedby')?.split(' ')).toContain(alertId)
    expect(email.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(email)
  })

  it('disables the email of another org admin with a visible reason, name stays editable', async () => {
    await open('Ada Admin')
    const email = screen.getByLabelText(/^Email/) as HTMLInputElement
    expect(email.disabled).toBe(true)
    expect(screen.getByTestId('edit-email-locked-reason').textContent).toContain('other org admins')
    expect((screen.getByLabelText(/^Display name/) as HTMLInputElement).disabled).toBe(false)
  })

  it('does not require an email for a person with none when only the name changes', async () => {
    vi.mocked(updateOrgPersonName).mockResolvedValue(PLAIN)
    await open('Pat Plain')
    type('Display name', 'Patricia Plain')
    save()
    await waitFor(() => expect(updateOrgPersonName).toHaveBeenCalledWith('p-plain', 'Patricia Plain'))
    expect(updateOrgPersonEmail).not.toHaveBeenCalled()
  })
})

describe('delete person (#885)', () => {
  const open = async (name: string) => {
    renderPage()
    await screen.findByTestId('org-people-table')
    fireEvent.click(screen.getByRole('button', { name: `Delete ${name}` }))
    return screen.getByTestId('delete-person-dialog')
  }
  const confirm = () => fireEvent.click(screen.getByTestId('delete-person-confirm'))

  it('opens naming the person and the consequences, with Cancel focused', async () => {
    const dialog = await open('Pat Plain')
    expect(within(dialog).getByText('Delete Pat Plain?')).toBeTruthy()
    for (const text of ['no longer sign in', 'removed from every exercise', 'past exercise records', 'cannot be undone', 'new person']) {
      expect(dialog.textContent).toContain(text)
    }
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('delete-person-cancel')))
    expect(deleteOrgPerson).not.toHaveBeenCalled()
  })

  it('Cancel closes without calling the service', async () => {
    await open('Pat Plain')
    fireEvent.click(screen.getByTestId('delete-person-cancel'))
    await waitFor(() => expect(screen.queryByTestId('delete-person-dialog')).toBeNull())
    expect(deleteOrgPerson).not.toHaveBeenCalled()
  })

  it('confirm deletes, refetches, announces success and closes', async () => {
    vi.mocked(deleteOrgPerson).mockResolvedValue(undefined)
    await open('Pat Plain')
    confirm()
    await waitFor(() => expect(deleteOrgPerson).toHaveBeenCalledWith('p-plain'))
    await waitFor(() => expect(screen.queryByTestId('delete-person-dialog')).toBeNull())
    expect(screen.getByTestId('org-people-action-status').textContent).toBe('Pat Plain was deleted.')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('org-people-table')))
    await waitFor(() => expect(vi.mocked(listOrgPeople).mock.calls.length).toBeGreaterThan(1))
  })

  it('marks both buttons aria-disabled while pending and ignores a second confirm', async () => {
    vi.mocked(deleteOrgPerson).mockReturnValue(new Promise(() => {}))
    await open('Pat Plain')
    confirm()
    await waitFor(() => expect(screen.getByTestId('delete-person-confirm').getAttribute('aria-disabled')).toBe('true'))
    expect(screen.getByTestId('delete-person-cancel').getAttribute('aria-disabled')).toBe('true')
    confirm()
    expect(deleteOrgPerson).toHaveBeenCalledTimes(1)
  })

  it.each([
    [409, 'cannot-delete-self', 'cannot delete your own'],
    [409, 'target-is-org-admin', 'Select Remove admin'],
    [409, 'last-planner', 'Add another planner'],
    [409, 'concurrent-change', 'try again'],
    [403, undefined, 'no longer an organization admin'],
    [500, undefined, 'nothing was deleted'],
  ])('%s %s shows its message in the alert with an icon and keeps the dialog open', async (status, code, text) => {
    vi.mocked(deleteOrgPerson).mockRejectedValue(new OrgPeopleError('x', { status, code }))
    await open('Pat Plain')
    confirm()
    const alert = await screen.findByTestId('delete-person-error')
    await waitFor(() => expect(alert.textContent).toContain(text))
    expect(alert.getAttribute('role')).toBe('alert')
    expect(alert.querySelector('svg')).not.toBeNull()
    expect(screen.getByTestId('delete-person-dialog')).toBeTruthy()
  })

  it('404 closes the dialog, announces already removed and parks focus on the table', async () => {
    vi.mocked(deleteOrgPerson).mockRejectedValue(new OrgPeopleError('x', { status: 404 }))
    await open('Pat Plain')
    confirm()
    await waitFor(() => expect(screen.queryByTestId('delete-person-dialog')).toBeNull())
    expect(screen.getByTestId('org-people-action-status').textContent).toBe(
      'Pat Plain was already removed. The list has been refreshed.',
    )
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('org-people-table')))
  })

  it('offers no Delete on the caller\'s own row', async () => {
    const selfId = stubbedSession()?.personId
    expect(selfId).toBeTruthy()
    vi.mocked(listOrgPeople).mockResolvedValue(page([person({ id: selfId as string, displayName: 'Sam Self' }), PLAIN]))
    renderPage()
    await screen.findByTestId('org-people-table')
    expect(screen.queryByRole('button', { name: 'Delete Sam Self' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Delete Pat Plain' })).toBeTruthy()
  })

  it('disables Delete for a peer org admin with a visible reason tied by aria-describedby', async () => {
    renderPage()
    await screen.findByTestId('org-people-table')
    const button = screen.getByRole('button', { name: 'Delete Ada Admin' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    const reason = within(screen.getByTestId('org-person-p-admin')).getByTestId('delete-unavailable-reason')
    expect(reason.textContent).toContain('Select Remove admin')
    expect(button.getAttribute('aria-describedby')).toBe(reason.id)
  })
})

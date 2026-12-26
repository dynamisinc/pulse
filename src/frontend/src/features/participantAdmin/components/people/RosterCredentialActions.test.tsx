/**
 * RosterCredentialActions (#576), driven through the stateful roster mock backend: the Reset link
 * and Temporary password actions show their secret ONCE with Copy, gate on `hasEmail`, map 409/503
 * to plain text, and leave nothing behind in the list data or the DOM after the dialog closes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configure, fireEvent, screen, waitFor } from '@testing-library/react'
import * as rosterService from '../../services/rosterService'
import { RosterError } from '../../services/rosterService'
import { useRoster } from '../../hooks/useRoster'
import { resetRosterMocks } from '../../mocks/rosterMocks'
import { renderWithProviders } from '../../test/renderWithProviders'
import { setupUser } from '../../test/userEvents'
import { RosterRowActions } from './RosterRowActions'

vi.setConfig({ testTimeout: 30_000 })
configure({ asyncUtilTimeout: 10_000 })

vi.mock('../../services/rosterService', async importOriginal => {
  const actual = await importOriginal<typeof import('../../services/rosterService')>()
  return {
    ...actual,
    issueResetLink: vi.fn(actual.issueResetLink),
    issueTemporaryPassword: vi.fn(actual.issueTemporaryPassword),
  }
})

const issueResetLink = vi.mocked(rosterService.issueResetLink)
const issueTemporaryPassword = vi.mocked(rosterService.issueTemporaryPassword)

/** Mock seed ids (see rosterMocks): DANA has an email; MARCUS has none; JORDAN is disabled. */
const DANA = 'mock-acct-001'
const MARCUS = 'mock-acct-002'
const JORDAN = 'mock-acct-006'

function LiveRow({ id }: { id: string }) {
  const { data } = useRoster()
  const entry = data?.participants.find(p => p.id === id)
  return entry ? <RosterRowActions entry={entry} onReport={() => {}} timeZone="UTC" /> : null
}

async function renderRow(id: string) {
  const view = renderWithProviders(<LiveRow id={id} />)
  await screen.findByRole('group', { name: /^actions for/i })
  return { ...view, user: setupUser() }
}

function stubClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true })
}

beforeEach(() => {
  resetRosterMocks()
  issueResetLink.mockClear()
  issueTemporaryPassword.mockClear()
})

afterEach(() => stubClipboard(undefined))

describe('gating', () => {
  it('a row with an email offers Reset link but NOT Temporary password', async () => {
    await renderRow(DANA)
    expect(screen.getByRole('button', { name: 'Password reset link for Dana Whitfield' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /temporary password/i })).not.toBeInTheDocument()
  })

  it('a row without an email (hasEmail false) offers both', async () => {
    await renderRow(MARCUS)
    expect(screen.getByRole('button', { name: 'Password reset link for Marcus Oyelaran' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Temporary password for Marcus Oyelaran' })).toBeInTheDocument()
  })

  it('a disabled row offers neither', async () => {
    await renderRow(JORDAN)
    expect(screen.queryByRole('button', { name: /reset link|temporary password/i })).not.toBeInTheDocument()
  })
})

describe('Reset link', () => {
  it('confirms first, then shows the link once with Copy, and drops it on Done', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const { user } = await renderRow(DANA)
    stubClipboard({ writeText }) // after setupUser(), which installs its own stub

    await user.click(screen.getByRole('button', { name: 'Password reset link for Dana Whitfield' }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Create a reset link for Dana Whitfield?')
    expect(issueResetLink).not.toHaveBeenCalled()
    expect(screen.queryByTestId('roster-credential-secret')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('roster-credential-confirm'))
    const secret = await screen.findByTestId('roster-credential-secret')
    expect(secret).toHaveTextContent('https://pulse.example.test/reset#token=MOCK-RESET-mock-acct-001')
    expect(screen.getByTestId('roster-credential-result')).toHaveTextContent('shown once')
    expect(issueResetLink).toHaveBeenCalledWith(DANA)
    expect(screen.getByTestId('roster-credential-status')).toHaveTextContent('shown once')

    await user.click(screen.getByTestId('roster-credential-copy'))
    expect(writeText).toHaveBeenCalledWith('https://pulse.example.test/reset#token=MOCK-RESET-mock-acct-001')
    await waitFor(() =>
      expect(screen.getByTestId('roster-credential-status')).toHaveTextContent('copied to the clipboard'))

    await user.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(document.body.textContent).not.toContain('MOCK-RESET')
    // Focus returns to the button that opened the dialog.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Password reset link for Dana Whitfield' })).toHaveFocus())
  })

  it('Cancel creates nothing', async () => {
    const { user } = await renderRow(DANA)
    await user.click(screen.getByRole('button', { name: 'Password reset link for Dana Whitfield' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(issueResetLink).not.toHaveBeenCalled()
  })

  it('maps a 503 reset-link-unavailable to plain text inside the dialog (no secret)', async () => {
    issueResetLink.mockRejectedValueOnce(new RosterError('x', { status: 503, code: 'reset-link-unavailable' }))
    const { user } = await renderRow(DANA)
    await user.click(screen.getByRole('button', { name: 'Password reset link for Dana Whitfield' }))
    await user.click(screen.getByTestId('roster-credential-confirm'))
    const alert = await screen.findByTestId('roster-credential-error')
    await waitFor(() => expect(alert).toHaveTextContent('aren\'t available right now'))
    expect(alert).toHaveTextContent('Nothing was created.')
    expect(screen.queryByTestId('roster-credential-secret')).not.toBeInTheDocument()
    // The dialog stays open for a retry.
    expect(screen.getByTestId('roster-credential-confirm')).toBeInTheDocument()
  })

  it('maps a 409 account-disabled to plain text', async () => {
    issueResetLink.mockRejectedValueOnce(new RosterError('x', { status: 409, code: 'account-disabled' }))
    const { user } = await renderRow(DANA)
    await user.click(screen.getByRole('button', { name: 'Password reset link for Dana Whitfield' }))
    await user.click(screen.getByTestId('roster-credential-confirm'))
    await waitFor(() =>
      expect(screen.getByTestId('roster-credential-error')).toHaveTextContent('access is disabled'))
  })

  it('does not keep the link in the roster list query data', async () => {
    const { user, queryClient } = await renderRow(DANA)
    await user.click(screen.getByRole('button', { name: 'Password reset link for Dana Whitfield' }))
    await user.click(screen.getByTestId('roster-credential-confirm'))
    await screen.findByTestId('roster-credential-secret')
    const cached = JSON.stringify(queryClient.getQueryCache().getAll().map(q => q.state.data))
    expect(cached).not.toContain('MOCK-RESET')
    await user.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0))
  })
})

describe('Temporary password', () => {
  it('shows the password once with Copy, its expiry, and the one-sign-in warning', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const { user } = await renderRow(MARCUS)
    stubClipboard({ writeText })

    await user.click(screen.getByRole('button', { name: 'Temporary password for Marcus Oyelaran' }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent('one sign-in only')
    await user.click(screen.getByTestId('roster-credential-confirm'))

    expect(await screen.findByTestId('roster-credential-secret')).toHaveTextContent('mock-Temp-4829-pass')
    const warning = screen.getByTestId('roster-credential-warning')
    expect(warning).toHaveTextContent('works for one sign-in only')
    expect(warning).toHaveTextContent('must then choose a new password')
    expect(warning).toHaveTextContent(/It expires .*UTC/)
    expect(issueTemporaryPassword).toHaveBeenCalledWith(MARCUS)

    await user.click(screen.getByTestId('roster-credential-copy'))
    expect(writeText).toHaveBeenCalledWith('mock-Temp-4829-pass')

    await user.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(document.body.textContent).not.toContain('mock-Temp-4829-pass')
  })

  it('maps 409 account-has-email to plain text', async () => {
    issueTemporaryPassword.mockRejectedValueOnce(
      new RosterError('x', { status: 409, code: 'account-has-email' }),
    )
    const { user } = await renderRow(MARCUS)
    await user.click(screen.getByRole('button', { name: 'Temporary password for Marcus Oyelaran' }))
    await user.click(screen.getByTestId('roster-credential-confirm'))
    await waitFor(() =>
      expect(screen.getByTestId('roster-credential-error')).toHaveTextContent('email on file'))
    expect(screen.queryByTestId('roster-credential-secret')).not.toBeInTheDocument()
  })
})

describe('double click', () => {
  it('two clicks on Confirm in one tick mint ONE secret (the in-flight guard)', async () => {
    const { user } = await renderRow(DANA)
    await user.click(screen.getByRole('button', { name: 'Password reset link for Dana Whitfield' }))

    const confirm = screen.getByTestId('roster-credential-confirm')
    // Same tick: the second click still sees the first render's `pending === false`.
    fireEvent.click(confirm)
    fireEvent.click(confirm)

    await screen.findByTestId('roster-credential-secret')
    expect(issueResetLink).toHaveBeenCalledTimes(1)
  })
})

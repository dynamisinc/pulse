/**
 * StaffAccountMenu.test.tsx — identity-auth-roles story 31 (#886): the staff account menu and
 * "Edit my name". Covers the ACs "Account menu" (staff sessions only, name shown, accessible name),
 * "Edit my name" (prefill + focus, one PATCH with the trimmed name, the cache updated so every
 * reader shows the new name without a refetch, success announced, focus back on the button),
 * "Validation and errors" (client rule, server codes, `role="alert"` with icon + words, field
 * invalid and focused) and "Dynamis note".
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ReactNode } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@mui/material/styles'
import { cobraTheme } from '@/theme/cobraTheme'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resetStubSession, setStubSession } from '@/core/auth/rolePermissions.testUtils'
import { USER_GUIDE_URL } from '@/features/staffShell/userGuide'
import { StaffAccountMenu } from './StaffAccountMenu'
import { useStaffDisplayName } from '../hooks/useStaffProfile'
import {
  getStaffProfile,
  StaffProfileError,
  updateStaffDisplayName,
} from '../services/staffProfileService'

vi.mock('@/core/auth/session', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/session')>()),
  useOptionalSession: (await import('@/core/auth/rolePermissions.testUtils')).stubbedSession,
}))
vi.mock('../services/staffProfileService', async importOriginal => ({
  ...(await importOriginal<typeof import('../services/staffProfileService')>()),
  getStaffProfile: vi.fn(),
  updateStaffDisplayName: vi.fn(),
}))

/** A second reader of the profile cache, standing in for the identity badge. */
function NameReader() {
  return <span data-testid="name-reader">{useStaffDisplayName()}</span>
}

function renderMenu(props: { iconOnly?: boolean } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={cobraTheme}>{children}</ThemeProvider>
      </QueryClientProvider>
    )
  }
  return render(
    <>
      <StaffAccountMenu {...props} />
      <NameReader />
    </>,
    { wrapper: Wrapper },
  )
}

async function openEditor() {
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Account menu for Jane Doe' }))
  await user.click(screen.getByRole('menuitem', { name: 'Edit my name' }))
  return user
}

beforeEach(() => {
  resetStubSession()
  vi.mocked(getStaffProfile).mockReset().mockResolvedValue({ displayName: 'Jane Doe', dynamisLinked: false })
  vi.mocked(updateStaffDisplayName).mockReset()
})

describe('StaffAccountMenu', () => {
  it('brings back the closed welcome cards, and says so (#964)', async () => {
    window.localStorage.setItem('pulse:dismissed:welcome:planner', '1')
    const user = userEvent.setup()
    renderMenu()
    await user.click(await screen.findByRole('button', { name: 'Account menu for Jane Doe' }))
    await user.click(screen.getByRole('menuitem', { name: 'Show tips again' }))
    expect(window.localStorage.getItem('pulse:dismissed:welcome:planner')).toBeNull()
    expect(await screen.findByText('The welcome tips will show again on your first page.')).toBeInTheDocument()
  })

  it('opens the user guide in a new tab, says so, and works with the keyboard', async () => {
    setStubSession({ role: 'evaluator', isLead: false })
    const user = userEvent.setup()
    renderMenu()
    await user.click(await screen.findByRole('button', { name: 'Account menu for Jane Doe' }))
    const help = screen.getByRole('menuitem', { name: 'Help (user guide, opens in a new tab)' })
    expect(help).toHaveAttribute('href', USER_GUIDE_URL)
    expect(help).toHaveAttribute('target', '_blank')
    expect(help).toHaveAttribute('rel', 'noopener noreferrer')
    await user.keyboard('{ArrowDown}')
    expect(help).toHaveFocus()
  })

  it('names a guide page that is in this repository', () => {
    const path = USER_GUIDE_URL.split('/blob/main/')[1] ?? ''
    expect(existsSync(resolve(process.cwd(), '../..', path))).toBe(true)
  })

  it.each(['planner', 'controller', 'evaluator', 'orgAdmin'] as const)(
    'shows the %s their own name, with the name in the accessible name',
    async role => {
      setStubSession({ role, isLead: false })
      renderMenu()
      const button = await screen.findByRole('button', { name: 'Account menu for Jane Doe' })
      expect(within(button).getByTestId('staff-account-menu-name')).toHaveTextContent('Jane Doe')
      expect(button).toHaveAttribute('aria-haspopup', 'menu')
    },
  )

  it('renders nothing for a participant-world session or no session', () => {
    setStubSession({ role: 'participant', isLead: false })
    const { unmount } = renderMenu()
    expect(screen.queryByTestId('staff-account-menu-button')).not.toBeInTheDocument()
    unmount()
    setStubSession({ role: undefined })
    renderMenu()
    expect(screen.queryByTestId('staff-account-menu-button')).not.toBeInTheDocument()
    expect(getStaffProfile).not.toHaveBeenCalled()
  })

  it('icon-only keeps the name in the accessible name', async () => {
    renderMenu({ iconOnly: true })
    const button = await screen.findByRole('button', { name: 'Account menu for Jane Doe' })
    expect(within(button).queryByTestId('staff-account-menu-name')).not.toBeInTheDocument()
  })

  it('saves the trimmed name once, updates every reader without a refetch, and announces it', async () => {
    vi.mocked(updateStaffDisplayName).mockResolvedValue({ displayName: 'Jordan Self', dynamisLinked: false })
    renderMenu()
    const user = await openEditor()

    const input = screen.getByTestId('edit-my-name-input')
    expect(input).toHaveValue('Jane Doe')
    expect(input).toHaveFocus()

    await user.clear(input)
    await user.type(input, '  Jordan Self  ')
    await user.click(screen.getByTestId('edit-my-name-save'))

    await waitFor(() => expect(screen.queryByTestId('edit-my-name-dialog')).not.toBeInTheDocument())
    expect(updateStaffDisplayName).toHaveBeenCalledTimes(1)
    expect(updateStaffDisplayName).toHaveBeenCalledWith('Jordan Self')
    expect(screen.getByTestId('staff-account-menu-name')).toHaveTextContent('Jordan Self')
    expect(screen.getByTestId('name-reader')).toHaveTextContent('Jordan Self')
    expect(getStaffProfile).toHaveBeenCalledTimes(1)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Account menu for Jordan Self' })).toHaveFocus())
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Your name is now Jordan Self.'))
  })

  it('treats a case-only correction as a change, sent and shown in the new casing', async () => {
    vi.mocked(updateStaffDisplayName).mockResolvedValue({ displayName: 'jane doe', dynamisLinked: false })
    renderMenu()
    const user = await openEditor()
    const input = screen.getByTestId('edit-my-name-input')
    await user.clear(input)
    await user.type(input, 'jane doe')
    const save = screen.getByTestId('edit-my-name-save')
    expect(save).toBeEnabled()
    await user.click(save)

    await waitFor(() => expect(screen.queryByTestId('edit-my-name-dialog')).not.toBeInTheDocument())
    expect(updateStaffDisplayName).toHaveBeenCalledWith('jane doe')
    expect(screen.getByTestId('staff-account-menu-name')).toHaveTextContent('jane doe')
  })

  it('keeps Save disabled until the name really changes', async () => {
    renderMenu()
    const user = await openEditor()
    const save = screen.getByTestId('edit-my-name-save')
    expect(save).toBeDisabled()
    await user.type(screen.getByTestId('edit-my-name-input'), '   ')
    expect(save).toBeDisabled()
  })

  it('refuses a blank name in an alert with an icon and words, and marks the field invalid', async () => {
    renderMenu()
    const user = await openEditor()
    const input = screen.getByTestId('edit-my-name-input')
    await user.clear(input)
    await user.click(screen.getByTestId('edit-my-name-save'))

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Enter your name.')
    expect(alert.querySelector('svg')).not.toBeNull()
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input.getAttribute('aria-describedby')).toContain(alert.id)
    expect(input).toHaveFocus()
    expect(updateStaffDisplayName).not.toHaveBeenCalled()
  })

  it.each([
    [400, 'invalid-display-name', 'Enter a name of 1 to 200 characters.'],
    [403, undefined, 'Your account can no longer be changed. Ask an org admin for help.'],
    [409, 'concurrent-change', 'Someone else changed your details at the same time. Try again.'],
    [undefined, undefined, 'Pulse could not be reached. Check your connection and try again.'],
  ] as const)('maps a %s %s answer to words in the alert and keeps the dialog open', async (status, code, text) => {
    vi.mocked(updateStaffDisplayName).mockRejectedValue(new StaffProfileError('Save name failed', { status, code }))
    renderMenu()
    const user = await openEditor()
    await user.type(screen.getByTestId('edit-my-name-input'), ' Jr')
    await user.click(screen.getByTestId('edit-my-name-save'))

    expect(await screen.findByText(text)).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(text)
    expect(screen.getByTestId('edit-my-name-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('staff-account-menu-name')).toHaveTextContent('Jane Doe')
    await waitFor(() => expect(screen.getByTestId('edit-my-name-input')).toHaveFocus())
  })

  it('shows the Dynamis note only for a Dynamis-linked staff record', async () => {
    vi.mocked(getStaffProfile).mockResolvedValue({ displayName: 'Jane Doe', dynamisLinked: true })
    renderMenu()
    await openEditor()
    const note = screen.getByTestId('edit-my-name-dynamis-note')
    expect(note).toHaveTextContent(/next Dynamis sign-in may replace this name/)
    expect(screen.getByTestId('edit-my-name-input').getAttribute('aria-describedby')).toContain(note.id)
  })

  it('shows no Dynamis note for a Pulse-local staff record', async () => {
    renderMenu()
    await openEditor()
    expect(screen.queryByTestId('edit-my-name-dynamis-note')).not.toBeInTheDocument()
  })
})

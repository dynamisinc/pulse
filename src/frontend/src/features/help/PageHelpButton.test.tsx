import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { StaffNavigationProvider, type StaffSurfaceRole } from '@/features/app-shell'
import { STAFF_ROUTE_REGISTRY } from '@/features/staff/staffRouteRegistry'
import { PageHelpButton } from './PageHelpButton'

const show = (path: string, role: StaffSurfaceRole) => render(
  <MemoryRouter initialEntries={[path]}>
    <StaffNavigationProvider registry={STAFF_ROUTE_REGISTRY} role={role}><PageHelpButton /></StaffNavigationProvider>
  </MemoryRouter>,
)

describe('PageHelpButton', () => {
  it('opens and closes with the keyboard, and gives focus back', async () => {
    const user = userEvent.setup()
    show('/staff/console', 'evaluator')
    const button = screen.getByRole('button', { name: 'Help: Controller Console' })

    await user.tab()
    expect(button).toHaveFocus()
    await user.keyboard('{Enter}')
    const panel = screen.getByRole('dialog', { name: 'Controller Console' })
    expect(panel).toHaveAccessibleDescription('Run the exercise from here.')
    expect(panel).toHaveTextContent('For your role: You can read everything here.')
    expect(screen.getByRole('link', { name: /^Read more in the guide \(opens in a new tab\)/ }))
      .toHaveAttribute('href', expect.stringContaining('controller-guide.md#console-tour'))

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(button).toHaveFocus()
  })

  it('names the page itself, not the one whose address it starts with', () => {
    show('/staff/console/report', 'controller')
    expect(screen.getByRole('button', { name: 'Help: Exercise Report' })).toBeInTheDocument()
  })

  it('shows nothing on an address that is no staff page', () => {
    show('/staff/nowhere', 'controller')
    expect(screen.queryByRole('button')).toBeNull()
  })
})

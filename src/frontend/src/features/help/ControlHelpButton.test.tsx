import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeProvider } from '@mui/material/styles'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { StaffNavigationProvider, type StaffSurfaceRole } from '@/features/app-shell'
import { cobraTheme } from '@/theme/cobraTheme'
import { seriousAxeViolations } from '@/test/axe'
import { ControlHelpButton } from './ControlHelpButton'
import { CONTROL_HELP, type HelpControlId, type HelpText } from './helpContent'

const show = (control: HelpControlId, role: StaffSurfaceRole) => render(
  <MemoryRouter>
    <ThemeProvider theme={cobraTheme}>
      <StaffNavigationProvider registry={[]} role={role}>
        <main><ControlHelpButton control={control} /></main>
      </StaffNavigationProvider>
    </ThemeProvider>
  </MemoryRouter>,
)

describe('ControlHelpButton', () => {
  it.each(Object.keys(CONTROL_HELP) as HelpControlId[])('opens and closes the help on %s by keyboard', async control => {
    const user = userEvent.setup()
    show(control, 'evaluator')
    await user.tab()
    await user.keyboard('{Enter}')
    const help: HelpText & { title: string } = CONTROL_HELP[control]
    const panel = screen.getByRole('dialog', { name: help.title })
    expect(panel).toHaveAccessibleDescription(help.summary)
    expect(await seriousAxeViolations(document.body)).toEqual([])

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole('button', { name: `Help: ${help.title}` })).toHaveFocus()
  })

  it('tells an evaluator that the console is view only, and a controller what they can do', async () => {
    const user = userEvent.setup()
    const { unmount } = show('review-queue', 'evaluator')
    await user.click(screen.getByRole('button'))
    expect(screen.getByRole('dialog')).toHaveTextContent('This console is view only for you.')
    unmount()

    show('review-queue', 'controller')
    await user.click(screen.getByRole('button'))
    expect(screen.getByRole('dialog')).toHaveTextContent('Any controller can decide on any draft.')
  })
})

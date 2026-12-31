import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeProvider } from '@mui/material/styles'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import { setActiveExercise, StaffAssignmentError } from '@/features/staff/services/staffAssignmentsService'
import { OpenConsoleButton } from './OpenConsoleButton'

vi.mock('@/features/staff/services/staffAssignmentsService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/staff/services/staffAssignmentsService')>()),
  setActiveExercise: vi.fn(),
}))

const mockSwitch = vi.mocked(setActiveExercise)

function renderButton() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ThemeProvider theme={cobraTheme}>
        <OpenConsoleButton exerciseId="ex-1" exerciseName="Harbor Freeze" />
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

describe('OpenConsoleButton', () => {
  beforeEach(() => {
    mockSwitch.mockReset()
  })

  it('switches to the exercise once, however often it is pressed', async () => {
    const user = userEvent.setup()
    mockSwitch.mockReturnValue(new Promise(() => {}))
    renderButton()

    const button = screen.getByRole('button', { name: 'Open console for Harbor Freeze' })
    await user.click(button)
    await user.click(button)

    expect(mockSwitch).toHaveBeenCalledTimes(1)
    expect(mockSwitch.mock.calls[0]?.[0]).toBe('ex-1')
    expect(button).toHaveTextContent('Opening…')
    expect(button).toHaveFocus()
  })

  it('says why when the server refuses', async () => {
    mockSwitch.mockRejectedValue(new StaffAssignmentError('no', { status: 403 }))
    renderButton()

    await userEvent.click(screen.getByRole('button', { name: 'Open console for Harbor Freeze' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('You are not assigned to that exercise.')
  })
})

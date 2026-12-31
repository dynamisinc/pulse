import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@mui/material/styles'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import {
  SignInMethodsError,
  getSignInMethods,
  setSignInMethods,
  type SignInMethodsState,
} from '../services/signInMethodsService'
import { SignInMethodsPanel } from './SignInMethodsPanel'

vi.mock('../services/signInMethodsService', async importOriginal => ({
  ...await importOriginal<typeof import('../services/signInMethodsService')>(),
  getSignInMethods: vi.fn(),
  setSignInMethods: vi.fn(),
}))

const mockGet = vi.mocked(getSignInMethods)
const mockSet = vi.mocked(setSignInMethods)

const ALL_ON: SignInMethodsState = {
  exerciseId: 'ex-1', personalLink: true, dayWord: true, password: true, hasParticipantAccounts: true,
}

async function show(state: SignInMethodsState = ALL_ON) {
  mockGet.mockResolvedValue(state)
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ThemeProvider theme={cobraTheme}><SignInMethodsPanel /></ThemeProvider>
    </QueryClientProvider>,
  )
  await screen.findByRole('group', { name: 'Sign-in methods' })
  return userEvent.setup()
}

const box = (name: string) => screen.getByRole('checkbox', { name })
const saveButton = () => screen.getByRole('button', { name: 'Save sign-in methods' })

beforeEach(() => {
  mockGet.mockReset()
  mockSet.mockReset()
})

describe('SignInMethodsPanel', () => {
  it('saves only the changed switch and shows what the server stored', async () => {
    const user = await show()
    expect(saveButton()).toBeDisabled()
    mockSet.mockResolvedValue({ ...ALL_ON, password: false })

    await user.click(box('Password'))
    await user.click(saveButton())

    expect(mockSet.mock.calls[0]?.[0]).toEqual({ password: false })
    expect(await screen.findByText(/^Saved\./)).toBeInTheDocument()
    expect(box('Password')).not.toBeChecked()
    expect(saveButton()).toBeDisabled()
  })

  it('does not send a switch that was put back as it was', async () => {
    const user = await show()
    mockSet.mockResolvedValue({ ...ALL_ON, dayWord: false })
    await user.click(box('Password'))
    await user.click(box('Password'))
    await user.click(box('Today’s word'))
    await user.click(saveButton())
    expect(JSON.parse(JSON.stringify(mockSet.mock.calls[0]?.[0]))).toEqual({ dayWord: false })
  })

  it('warns that links already given out stop working', async () => {
    const user = await show()
    await user.click(box('Password'))
    expect(screen.queryByText(/already gave out/)).not.toBeInTheDocument()
    await user.click(box('Personal link'))
    expect(screen.getByText(/Links and cards you already gave out will stop working/)).toBeInTheDocument()
  })

  it('does not let the last method go while there are participants', async () => {
    const user = await show({ ...ALL_ON, personalLink: false, password: false })
    await user.click(box('Today’s word'))
    expect(screen.getByRole('alert')).toHaveTextContent('at least one sign-in method must stay on')
    expect(saveButton()).toBeDisabled()
  })

  it('lets every method go in an exercise with no participants', async () => {
    const user = await show({
      ...ALL_ON, personalLink: false, password: false, hasParticipantAccounts: false,
    })
    await user.click(box('Today’s word'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(saveButton()).toBeEnabled()
  })

  it.each([
    [409, /at least one sign-in method must stay on/],
    [403, /Only a planner/],
    [undefined, /could not be reached/],
  ])('says why a save failed (%s)', async (status, message) => {
    const user = await show()
    mockSet.mockRejectedValue(new SignInMethodsError('no', status))
    await user.click(box('Password'))
    await user.click(saveButton())
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(box('Password')).not.toBeChecked()
  })
})

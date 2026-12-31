import { screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SignInMethodsError,
  getSignInMethods,
  type SignInMethodsState,
} from '@/features/planner/services/signInMethodsService'
import { renderWithProviders } from '../../test/renderWithProviders'
import { SignInMethodsNotice } from './SignInMethodsNotice'

vi.mock('@/features/planner/services/signInMethodsService', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/planner/services/signInMethodsService')>(),
  getSignInMethods: vi.fn(),
}))

const mockGet = vi.mocked(getSignInMethods)
const ALL_ON: SignInMethodsState = {
  exerciseId: 'ex-1', personalLink: true, dayWord: true, password: true, hasParticipantAccounts: true,
}

beforeEach(() => { mockGet.mockReset() })

describe('SignInMethodsNotice', () => {
  it('names the methods that are off', async () => {
    mockGet.mockResolvedValue({ ...ALL_ON, personalLink: false, password: false })
    renderWithProviders(<SignInMethodsNotice />)
    expect(await screen.findByRole('note'))
      .toHaveTextContent('Off for this exercise: personal links and passwords.')
  })

  it('warns when nobody can sign in', async () => {
    mockGet.mockResolvedValue({ ...ALL_ON, personalLink: false, dayWord: false, password: false })
    renderWithProviders(<SignInMethodsNotice />)
    expect(await screen.findByRole('alert')).toHaveTextContent('participants cannot sign in')
  })

  it.each([
    ['every method is on', () => mockGet.mockResolvedValue(ALL_ON)],
    ['the setting cannot be read', () => mockGet.mockRejectedValue(new SignInMethodsError('no', 403))],
  ])('shows nothing when %s', async (_, arrange) => {
    arrange()
    renderWithProviders(<SignInMethodsNotice />)
    await waitFor(() => expect(mockGet).toHaveBeenCalled())
    expect(screen.queryByTestId('roster-sign-in-methods')).not.toBeInTheDocument()
  })
})

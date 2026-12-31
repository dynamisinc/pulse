import { StrictMode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError, type AxiosResponse } from 'axios'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { completeSignIn } from '../completeSignIn'
import { StaffWorkAccountPage } from './StaffWorkAccountPage'

vi.mock('@/core/services/api', () => ({ api: { post: vi.fn() } }))
vi.mock('../completeSignIn', () => ({ completeSignIn: vi.fn() }))

const mockPost = vi.mocked(api.post)
const ENVELOPE = { data: { token: 'access', refreshToken: 'refresh', session: {} } }
const CHOICE = {
  data: {
    choiceToken: 'c1',
    choose: [{ slug: 'riverton', orgName: 'Riverton' }, { slug: 'lakeside', orgName: 'Lakeside' }],
  },
}

function refusal(status: number, data?: object): AxiosError {
  const error = new AxiosError('failed')
  error.response = { status, data } as AxiosResponse
  return error
}

function renderPage(fragment = '#ticket=t1') {
  window.history.replaceState(null, '', `/staff/sso${fragment}`)
  return render(
    <StrictMode>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><StaffWorkAccountPage /></MemoryRouter>
      </QueryClientProvider>
    </StrictMode>,
  )
}

describe('StaffWorkAccountPage', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    sessionStorage.setItem(
      'pulse.workAccountSignIn', JSON.stringify({ verifier: 'kept', orgSlug: 'riverton' }))
  })

  it('exchanges the ticket once, in the body, with the address already cleaned', async () => {
    let addressDuringRequest = ''
    mockPost.mockImplementation(() => {
      addressDuringRequest = window.location.href
      return Promise.resolve(ENVELOPE)
    })
    renderPage()

    await waitFor(() => expect(completeSignIn).toHaveBeenCalledTimes(1))
    expect(mockPost).toHaveBeenCalledExactlyOnceWith(
      '/auth/sso/complete',
      { ticket: 't1', verifier: 'kept', orgSlug: 'riverton' },
      { _pulseSkipAuthAttach: true },
    )
    expect(addressDuringRequest).not.toContain('t1')
    expect(completeSignIn).toHaveBeenCalledWith(
      { token: 'access', refreshToken: 'refresh' },
      expect.objectContaining({ persist: false, staffSignInSlug: 'riverton' }),
    )
    expect(sessionStorage.getItem('pulse.workAccountSignIn')).toBeNull()
  })

  it('says what is missing when their organization has not approved the app', () => {
    renderPage('#error=needs-approval')
    expect(screen.getByRole('alert')).toHaveTextContent('has to approve Pulse first')
  })

  it('tells the administrator who approved it that it is done', () => {
    sessionStorage.clear()
    renderPage('#approved=1')
    expect(screen.getByRole('status')).toHaveTextContent('Pulse is approved')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /^Back to/ })).toBeInTheDocument()
  })

  it('does not use a ticket that another browser began', async () => {
    sessionStorage.clear()
    renderPage()
    expect(screen.getByRole('alert')).toHaveTextContent('has expired')
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Pulse could not sign you in' })).toHaveFocus())
    expect(mockPost).not.toHaveBeenCalled()
  })

  it.each([
    ['declined', 'did not finish'],
    ['not-trusted', 'not set up to sign in'],
    ['failed', 'could not sign you in'],
  ])('explains %s and leads back to where they began', (code, text) => {
    renderPage(`#error=${code}`)
    expect(screen.getByRole('alert')).toHaveTextContent(text)
    expect(screen.getByRole('link', { name: 'Back to staff sign-in' }))
      .toHaveAttribute('href', '/o/riverton')
  })

  it('tells somebody who is not staff what the server says', async () => {
    mockPost.mockRejectedValue(
      refusal(403, { detail: 'There is no Pulse staff account for a@agency.gov.' }))
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('no Pulse staff account')
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  })

  it('tells somebody without a role that they are waiting, not that something failed', async () => {
    mockPost.mockRejectedValue(
      refusal(403, { detail: 'An administrator has to give you a role.', code: 'waiting-for-access' }))
    renderPage()
    expect(await screen.findByRole('heading', { name: 'Your account is waiting for access' }))
      .toHaveFocus()
    expect(screen.getByRole('status')).toHaveTextContent('Sign in again once they have.')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps the ticket for another try when the server cannot be reached', async () => {
    mockPost.mockRejectedValueOnce(new AxiosError('Network Error')).mockResolvedValueOnce(ENVELOPE)
    renderPage()
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(completeSignIn).toHaveBeenCalledTimes(1))
  })

  it('lets somebody in several organizations choose', async () => {
    mockPost.mockResolvedValueOnce(CHOICE).mockResolvedValueOnce(ENVELOPE)
    renderPage()

    // The heading takes focus in an effect, which can run just after it appears.
    const heading = await screen.findByRole('heading', { name: 'Choose an organization' })
    await waitFor(() => expect(heading).toHaveFocus())
    await userEvent.click(screen.getByRole('button', { name: 'Lakeside' }))

    await waitFor(() => expect(completeSignIn).toHaveBeenCalledTimes(1))
    expect(mockPost).toHaveBeenLastCalledWith(
      '/auth/staff/login/choose',
      { choiceToken: 'c1', orgSlug: 'lakeside' },
      { _pulseSkipAuthAttach: true },
    )
  })

  it('starts over when the choice took too long', async () => {
    mockPost.mockResolvedValueOnce(CHOICE).mockRejectedValueOnce(refusal(401))
    renderPage()
    await userEvent.click(await screen.findByRole('button', { name: 'Riverton' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('has expired')
    expect(screen.getByRole('link', { name: 'Back to staff sign-in' })).toBeInTheDocument()
  })
})

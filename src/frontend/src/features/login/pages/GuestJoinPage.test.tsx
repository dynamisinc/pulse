/** easy-login story 15: the group-link page on the real service with only the transport faked. */
import { StrictMode } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { AxiosError, type AxiosRequestConfig } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { clearTokens, getAccessToken, setTokens } from '@/core/auth'
import { contrastRatio } from '@/test/contrast'
import { readSrcFile } from '@/test/readSource'
import { readGuestJoinDraft } from '../guestJoinDraft'
import { resolveCurrentIdentity } from '../services/currentIdentity'
import { GuestJoinPage } from './GuestJoinPage'

vi.mock('@/core/exerciseContext', async importOriginal => ({
  ...(await importOriginal<object>()),
  resolveExerciseContext: vi.fn(() =>
    Promise.resolve({ exerciseId: 'ex', exerciseName: 'Harbor Demo' })),
}))
vi.mock('../services/currentIdentity', () => ({
  resolveCurrentIdentity: vi.fn(() => Promise.resolve({ kind: 'nobody' })),
}))

const TOKEN = 'the-group-token'
const post = vi.spyOn(api, 'post')

const ok = () => Promise.resolve({
  data: { token: 'access', refreshToken: 'refresh', session: { role: 'participant' } },
})
const refuse = (status: number, data: unknown = '') => () => Promise.reject(
  new AxiosError('x', 'E', undefined, undefined, {
    status, data, statusText: '', headers: {}, config: {} as never,
  }),
)

function open(path = `/join/guest/${TOKEN}`) {
  window.history.replaceState(null, '', path)
  const router = createMemoryRouter([
    { path: '/join/guest/:token', element: <GuestJoinPage /> },
    { path: '/join/guest', element: <GuestJoinPage /> },
    { path: '/login', element: <p>Sign in page</p> },
    { path: '/', element: <p>The feed</p> },
  ], { initialEntries: [path] })
  return render(
    <StrictMode>
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  )
}

const nameField = () => screen.findByLabelText('Your name')
const bodyOf = (call: number) => post.mock.calls[call]?.[1] as Record<string, string>

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  clearTokens()
  post.mockReset()
  vi.mocked(resolveCurrentIdentity).mockResolvedValue({ kind: 'nobody' })
})

describe('GuestJoinPage', () => {
  it('joins with one name and one button, and leaves nothing behind', async () => {
    post.mockImplementation(ok)
    open()
    expect(await screen.findByRole('heading', { name: 'Join Harbor Demo' })).toBeInTheDocument()

    await userEvent.type(await nameField(), '  Maria Lopez {Enter}')

    expect(await screen.findByText('The feed')).toBeInTheDocument()
    expect(post).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0]?.[0]).toBe('/auth/guest')
    expect(bodyOf(0)).toMatchObject({ token: TOKEN, displayName: 'Maria Lopez' })
    expect(bodyOf(0).joinKey).toMatch(/^[\w-]{32}$/)
    expect((post.mock.calls[0]?.[2] as AxiosRequestConfig).headers)
      .toEqual({ Authorization: false })
    expect(getAccessToken()).toBe('access')
    expect(readGuestJoinDraft()).toBeNull()
  })

  it('takes the token out of the address bar, and a refresh carries on with the name and key', async () => {
    post.mockImplementation(refuse(503))
    const first = open()
    await userEvent.type(await nameField(), 'Maria Lopez')
    expect(window.location.pathname).toBe('/join/guest')
    expect(readGuestJoinDraft()?.name).toBe('Maria Lopez')
    await userEvent.click(screen.getByRole('button', { name: 'Join' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't reach the session")
    first.unmount()

    post.mockImplementation(ok)
    open('/join/guest')
    expect(await nameField()).toHaveValue('Maria Lopez')
    await userEvent.click(screen.getByRole('button', { name: 'Join' }))

    await screen.findByText('The feed')
    expect(bodyOf(1)).toEqual(bodyOf(0))
  })

  it('sends one request for a double tap', async () => {
    let finish: (value: unknown) => void = () => undefined
    post.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    open()
    await userEvent.type(await nameField(), 'Maria')
    await userEvent.dblClick(screen.getByRole('button', { name: 'Join' }))

    expect(post).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Joining…' })).toBeInTheDocument()
    await act(async () => finish((await ok())))
    expect(await screen.findByText('The feed')).toBeInTheDocument()
  })

  it('keeps the name and says what to do when it is taken or not allowed', async () => {
    post.mockImplementationOnce(refuse(409, { code: 'name-taken' }))
    post.mockImplementationOnce(refuse(400, { code: 'name-invalid', detail: 'Use only letters.' }))
    open()
    const field = await nameField()
    await userEvent.type(field, 'Maria Lopez{Enter}')

    expect(await screen.findByRole('alert')).toHaveTextContent('That name is taken. Try adding an initial.')
    expect(field).toHaveValue('Maria Lopez')
    expect(field).toHaveFocus()
    expect(field).toBeInvalid()
    expect(field).toHaveAccessibleDescription(/That name is taken/)

    await userEvent.type(field, '!{Enter}')
    expect(await screen.findByText('Use only letters.')).toBeInTheDocument()
  })

  it('asks for a name before it sends anything', async () => {
    open()
    await nameField()
    await userEvent.click(screen.getByRole('button', { name: 'Join' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Type your name to join.')
    expect(post).not.toHaveBeenCalled()
  })

  it.each([
    ['link-full', 409, /session is full/i],
    ['link-closed', 409, /closed right now/i],
    ['exercise-not-open', 409, /isn't open yet/i],
    [undefined, 429, /wait a minute/i],
    [undefined, 500, /couldn't reach/i],
  ])('keeps the form for a problem that may pass (%s, %i)', async (code, status, words) => {
    post.mockImplementation(refuse(status, { code }))
    open()
    await userEvent.type(await nameField(), 'Maria{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent(words)
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.getByLabelText('Your name')).toHaveValue('Maria')
  })

  it.each([
    ['link-expired', 409, /expired/i],
    ['exercise-ended', 409, /has ended/i],
    [undefined, 401, /isn't working any more/i],
  ])('replaces the form for a link that is no good (%s, %i)', async (code, status, words) => {
    post.mockImplementation(refuse(status, { code }))
    open()
    await userEvent.type(await nameField(), 'Maria{Enter}')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(words)
    expect(alert).toHaveFocus()
    expect(screen.queryByLabelText('Your name')).not.toBeInTheDocument()
    expect(readGuestJoinDraft()).toBeNull()
  })

  it('says to open the link again when there is none', async () => {
    open('/join/guest')
    expect(await screen.findByText(/open the link your host shared again/i)).toBeInTheDocument()
  })

  it('offers to continue as the guest this browser already is', async () => {
    vi.mocked(resolveCurrentIdentity).mockResolvedValue({ kind: 'participant', name: 'Maria Lopez' })
    setTokens({ token: 'old' })
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Continue as Maria Lopez' }))
    expect(await screen.findByText('The feed')).toBeInTheDocument()
    expect(post).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe('old')
  })

  it('lets someone else join on the same device, once', async () => {
    vi.mocked(resolveCurrentIdentity).mockResolvedValue({ kind: 'participant', name: 'Maria Lopez' })
    open()
    await screen.findByRole('button', { name: 'Continue as Maria Lopez' })
    const before = readGuestJoinDraft()?.joinKey
    await userEvent.click(screen.getByRole('button', { name: 'Join as someone else' }))
    expect(await nameField()).toHaveValue('')
    await waitFor(() => expect(readGuestJoinDraft()?.joinKey).not.toBe(before))
    expect(screen.queryByRole('button', { name: /Continue as/ })).not.toBeInTheDocument()
  })

  it('warns staff that joining signs them out', async () => {
    vi.mocked(resolveCurrentIdentity).mockResolvedValue({ kind: 'staff' })
    open()
    expect(await screen.findByText(/signs you out of the staff pages/i)).toBeInTheDocument()
    expect(await nameField()).toBeInTheDocument()
  })
})

describe('GuestJoinPage source', () => {
  const css = readSrcFile('features/login/pages/GuestJoinPage.module.css').replace(/\/\*[\s\S]*?\*\//g, '')

  it('is participant world and logs nothing', () => {
    for (const file of [
      'features/login/pages/GuestJoinPage.tsx',
      'features/login/services/guestJoinService.ts',
      'features/login/services/currentIdentity.ts',
      'features/login/guestJoinDraft.ts',
    ]) {
      const source = readSrcFile(file)
      expect(source, file).not.toMatch(/from '(@mui|@\/theme|.*participantAdmin)/)
      expect(source, file).not.toMatch(/console\.|dangerouslySetInnerHTML/)
    }
  })

  it('uses 16px text or larger and readable colours', () => {
    const sizes = [...css.matchAll(/font-size:\s*(\d+)px/g)].map(match => Number(match[1]))
    expect(sizes.length).toBeGreaterThan(3)
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16)
    for (const colour of css.matchAll(/[^-]color:\s*(#[0-9a-f]{6})/g)) {
      expect(contrastRatio(colour[1] ?? '', '#ffffff')).toBeGreaterThanOrEqual(4.5)
    }
  })
})

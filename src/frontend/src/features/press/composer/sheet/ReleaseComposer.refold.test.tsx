/**
 * Story 07, re-review fold: the identity binding of autosave (CR-001), the adoption exemption
 * of the leave guard (W-1), no timers after unmount (W-2), the org lock during a create (W-3),
 * honest copy (W-5), focus on Stay (W-6), and a committed-but-unreadable create (story 04).
 * The real composer, hooks and press mock run; only the network seam (`api`), the token store's
 * markers, the exercise context and the media upload are stubbed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Link, RouterProvider, createMemoryRouter } from 'react-router-dom'
import { AxiosError } from 'axios'
import userEvent from '@testing-library/user-event'
import { api } from '@/core/services/api'
import { axiosError } from '@/features/channels/data/dataTestUtils'
import { MOCK_HARBOR_ORG, MOCK_KESTREL_ORG, MOCK_RETURNED_RELEASE_AUTHOR } from '../../mocks'
import { retryAfterMsOf } from '../../data'
import { isAdoptionOfOwnDraft } from '../../pages/composePath'
import { PressChannel } from '../../PressChannel'
import { ReleaseComposer, type ComposerSlotContext } from './ReleaseComposer'
import { installComposerHarness, renderWithProviders } from './testing/composerTestUtils'

const markers = vi.hoisted(() => ({ session: null as string | null, page: null as string | null }))

vi.mock('@/core/auth/tokenStore', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/tokenStore')>()),
  getSessionMarker: () => markers.session,
  getPageSessionMarker: () => markers.page,
  isPageIdentityCurrent: () => markers.session === markers.page,
}))
// The write gate (`useCanWrite`) reads the session.
vi.mock('@/core/auth/session', async importOriginal => ({
  ...await importOriginal<typeof import('@/core/auth/session')>(),
  useSession: () => ({ isReadOnly: false }),
}))
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))
const uploadStart = vi.hoisted(() => vi.fn())

vi.mock('@/core/media', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/media')>()),
  useMediaUpload: () => ({
    start: (...args: unknown[]) => {
      uploadStart(...args)
      return Promise.resolve({
        id: 'media-9', kind: 'image', url: '/mock-media/x.jpg', width: 400, height: 300,
      })
    },
    state: 'idle',
    progress: 0,
    cancel: () => {},
  }),
}))

installComposerHarness()
afterEach(() => {
  markers.session = null
  markers.page = null
})

const BOTH = [MOCK_KESTREL_ORG, MOCK_HARBOR_ORG]
const headline = () => screen.getByRole('textbox', { name: 'Headline' }) as HTMLTextAreaElement
const status = () => screen.getByTestId('autosave-status')

function reply(data: unknown) {
  return { data, status: 200, statusText: 'OK', headers: {}, config: {} as never }
}

function failure(status: number, data: unknown = null, headers: Record<string, string> = {}) {
  return new AxiosError('failed', String(status), undefined, undefined, {
    status, data, statusText: 'x', headers, config: {} as never,
  })
}

function mount(props: Partial<Parameters<typeof ReleaseComposer>[0]> = {}) {
  return renderWithProviders(
    <ReleaseComposer orgs={BOTH} initialRelease={null} debounceMs={15} {...props} />,
  )
}

function newClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
}

describe('CR-001: autosave is bound to the identity the page signed in as', () => {
  it('sends nothing once another tab signed in as someone else, and says why', async () => {
    markers.session = 'sess-a'
    markers.page = 'sess-a'
    const put = vi.spyOn(api, 'put')
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    await userEvent.type(headline(), '!')
    await waitFor(() => expect(status().textContent).toMatch(/^Saved at/))
    const sent = put.mock.calls.length
    markers.session = 'sess-b'
    await userEvent.type(headline(), '?')
    await waitFor(() => expect(status().textContent).toMatch(/signed in as someone else/))
    expect(put.mock.calls.length).toBe(sent)
    // A Retry could never succeed here: the status offers Reload, and says only "Not saved".
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeTruthy()
    expect(status().textContent).not.toMatch(/retry/i)
    // Read-only, but the text stays on the sheet to select and copy.
    expect(headline().readOnly).toBe(true)
    await userEvent.type(headline(), 'more')
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(put.mock.calls.length).toBe(sent)
    expect(headline().value).toMatch(/\?$/)
  })

  it('does not hold up the identity reload with a leave prompt (and still prompts otherwise)', async () => {
    markers.session = 'sess-a'
    markers.page = 'sess-a'
    vi.spyOn(api, 'put').mockRejectedValue(failure(400))
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    await userEvent.type(headline(), '!')
    await waitFor(() => expect(status().textContent).toMatch(/Not saved/))
    const before = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(before)
    expect(before.defaultPrevented).toBe(true)
    markers.session = null
    const after = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(after)
    expect(after.defaultPrevented).toBe(false)
  })
})

describe('W-2: no timer outlives the sheet', () => {
  it('an unmount flush answered 429 + Retry-After arms no retry', async () => {
    const put = vi.spyOn(api, 'put').mockRejectedValue(failure(429, null, { 'retry-after': '0' }))
    const view = mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR, debounceMs: 5000 })
    await userEvent.type(headline(), '!')
    expect(put).not.toHaveBeenCalled()
    view.unmount()
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    await new Promise(resolve => setTimeout(resolve, 120))
    expect(put).toHaveBeenCalledTimes(1)
  })

  it('Retry-After is capped at 30 seconds', () => {
    const error = (value: string) => ({ response: { headers: { 'retry-after': value } } })
    expect(retryAfterMsOf(error('600'))).toBe(30_000)
    expect(retryAfterMsOf(error('2'))).toBe(2000)
    expect(retryAfterMsOf(error('soon'))).toBeNull()
  })
})

describe('W-3: the organization cannot change during or after the first save', () => {
  it('locks the chip while the create is in flight and keeps the server\'s org after', async () => {
    let finish: (() => void) | null = null
    const post = vi.spyOn(api, 'post').mockImplementation(() => new Promise(resolve => {
      finish = () => resolve(reply({
        ...MOCK_RETURNED_RELEASE_AUTHOR,
        id: 'rel-1',
        state: 'draft',
        orgPersonaId: MOCK_HARBOR_ORG.personaId,
        headline: 'x',
        version: 1,
      }))
    }))
    const put = vi.spyOn(api, 'put').mockResolvedValue(reply({
      ...MOCK_RETURNED_RELEASE_AUTHOR,
      id: 'rel-1',
      state: 'draft',
      orgPersonaId: MOCK_HARBOR_ORG.personaId,
      headline: 'xy',
      version: 2,
    }))
    mount()
    await userEvent.type(headline(), 'x')
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('button', { name: /Releasing as/ })).toBeNull()
    expect(screen.getByTestId('releasing-as-reason').textContent).toMatch(/first save is in progress/)
    await act(async () => { (finish as unknown as () => void)() })
    await waitFor(() => expect(status().textContent).toMatch(/^Saved at/))
    await userEvent.type(headline(), 'y')
    await waitFor(() => expect(put).toHaveBeenCalled())
    const sentBody = put.mock.calls[0]?.[1] as { orgPersonaId: string }
    // The server's org wins: the PUT carries it and the sheet snapped back to it.
    expect(sentBody.orgPersonaId).toBe(MOCK_HARBOR_ORG.personaId)
    expect(screen.getByRole('heading', { name: 'Harbor Point Fire Rescue' })).toBeTruthy()
  })
})

const GUID = '3f2b8c1e-5d4a-4b7e-9c10-0a1b2c3d4e5f'

describe('story 04: a create that committed but could not be read back', () => {
  const copy = {
    ...MOCK_RETURNED_RELEASE_AUTHOR,
    id: GUID,
    state: 'draft' as const,
    orgPersonaId: MOCK_KESTREL_ORG.personaId,
    headline: 'x',
    version: 2,
  }
  const committed500 = () => failure(500, { title: 'Internal Server Error', status: 500, id: GUID })

  /** Real mock adapter for everything except the release routes, which answer `copy` or fail. */
  function stubReleaseReads(readable: boolean) {
    const realGet = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation((url, config) => {
      if (String(url).includes('/press/releases/')) {
        return readable ? Promise.resolve(reply(copy)) : Promise.reject(failure(500))
      }
      return realGet(url, config)
    })
  }

  async function mountRouted(entries: string[]) {
    const router = createMemoryRouter([
      { path: '/press/*', element: <PressChannel options={{ compose: { debounceMs: 15 } }} /> },
    ], { initialEntries: entries })
    render(
      <QueryClientProvider client={newClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )
    return router
  }

  it('re-read fails: no PUT, no re-POST, a Reload action, and the address already follows the id', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValue(committed500())
    stubReleaseReads(false)
    const put = vi.spyOn(api, 'put')
    const router = await mountRouted(['/press/compose'])
    await userEvent.type(await screen.findByRole('textbox', { name: 'Headline' }), 'x')
    await waitFor(() => expect(status().textContent).toMatch(/saved, but it could not be loaded/))
    expect(status().textContent).toMatch(/Reload to keep editing/)
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(router.state.location.pathname).toBe(`/press/compose/${GUID}`)
    await userEvent.type(headline(), 'yz')
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(post).toHaveBeenCalledTimes(1)
    expect(put).not.toHaveBeenCalled()
  })

  it('re-read works and nothing was typed since: the copy is the sheet, no second write', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValue(committed500())
    stubReleaseReads(true)
    const put = vi.spyOn(api, 'put')
    const router = await mountRouted(['/press/compose'])
    await userEvent.type(await screen.findByRole('textbox', { name: 'Headline' }), 'x')
    await waitFor(() => expect(status().textContent).toMatch(/^Saved at/))
    expect(router.state.location.pathname).toBe(`/press/compose/${GUID}`)
    expect(post).toHaveBeenCalledTimes(1)
    expect(put).not.toHaveBeenCalled()
  })

  it('re-read works and text was typed during the create: PUT at the copy\'s version', async () => {
    let fail: (() => void) | null = null
    const post = vi.spyOn(api, 'post').mockImplementation(() => new Promise((_resolve, reject) => {
      fail = () => reject(committed500())
    }))
    stubReleaseReads(true)
    const put = vi.spyOn(api, 'put').mockResolvedValue(reply({ ...copy, headline: 'xy', version: 3 }))
    const router = await mountRouted(['/press/compose'])
    await userEvent.type(await screen.findByRole('textbox', { name: 'Headline' }), 'x')
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    await userEvent.type(headline(), 'y')
    await act(async () => { (fail as unknown as () => void)() })
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    expect(String(put.mock.calls[0]?.[0])).toMatch(new RegExp(`/press/releases/${GUID}$`))
    expect((put.mock.calls[0]?.[1] as { version: number }).version).toBe(2)
    expect(router.state.location.pathname).toBe(`/press/compose/${GUID}`)
    await waitFor(() => expect(status().textContent).toMatch(/^Saved at/))
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('reads the id from a well-formed Location header when the body has none', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValue(
      failure(500, { title: 'Internal Server Error' }, { location: `/api/press/releases/${GUID}` }),
    )
    stubReleaseReads(true)
    const router = await mountRouted(['/press/compose'])
    await userEvent.type(await screen.findByRole('textbox', { name: 'Headline' }), 'x')
    await waitFor(() => expect(router.state.location.pathname).toBe(`/press/compose/${GUID}`))
    expect(post).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a body id that is not a Guid', { title: 'e', id: '../../admin' }, {}],
    ['a malformed Location', { title: 'e' }, { location: '/api/press/releases/not-a-guid' }],
    ['a Location with the wrong path', { title: 'e' }, { location: `/api/other/${GUID}` }],
  ])('%s: the outcome is unknown, so it never re-POSTs and asks for a reload', async (_name, body, headers) => {
    const post = vi.spyOn(api, 'post').mockRejectedValue(failure(500, body, headers))
    const put = vi.spyOn(api, 'put')
    mount()
    await userEvent.type(headline(), 'x')
    await waitFor(() => expect(status().textContent).toMatch(/may have been saved/))
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeTruthy()
    await userEvent.type(headline(), 'yz')
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(post).toHaveBeenCalledTimes(1)
    expect(put).not.toHaveBeenCalled()
  })

  it('a 500 with no id wrote nothing: the create may be retried', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValue(failure(500, { title: 'Internal Server Error' }))
    const put = vi.spyOn(api, 'put')
    mount()
    await userEvent.type(headline(), 'x')
    await waitFor(() => expect(status().textContent).toMatch(/Not saved/))
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    await userEvent.type(headline(), 'y')
    await waitFor(() => expect(post.mock.calls.length).toBeGreaterThanOrEqual(2))
    expect(put).not.toHaveBeenCalled()
  })
})

describe('re-review 3: reload states keep what they must and lock what they must', () => {
  const unknown500 = () => failure(500, { title: 'e', id: '../../admin' })

  it('W-1: an unknown commit keeps the text unsaved: leaving prompts, and the note says to copy it', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(unknown500())
    mount()
    await userEvent.type(headline(), 'my words')
    await waitFor(() => expect(status().textContent).toMatch(/Copy your text before you reload/))
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it('W-1: a committed-but-unreadable create is clean unless more was typed during it', async () => {
    const G = '3f2b8c1e-5d4a-4b7e-9c10-0a1b2c3d4e5f'
    let fail: (() => void) | null = null
    vi.spyOn(api, 'post').mockImplementation(() => new Promise((_resolve, reject) => {
      fail = () => reject(failure(500, { id: G }))
    }))
    vi.spyOn(api, 'get').mockRejectedValue(failure(500))
    mount()
    await userEvent.type(headline(), 'x')
    await waitFor(() => expect(fail).not.toBeNull())
    await act(async () => { (fail as unknown as () => void)() })
    await waitFor(() => expect(status().textContent).toMatch(/saved, but it could not be loaded/))
    const clean = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(clean)
    expect(clean.defaultPrevented).toBe(false)
  })

  it('W-1: typed during the create, the same state prompts before leaving', async () => {
    const G = '3f2b8c1e-5d4a-4b7e-9c10-0a1b2c3d4e5f'
    let fail: (() => void) | null = null
    const post = vi.spyOn(api, 'post').mockImplementation(() => new Promise((_resolve, reject) => {
      fail = () => reject(failure(500, { id: G }))
    }))
    vi.spyOn(api, 'get').mockRejectedValue(failure(500))
    mount()
    await userEvent.type(headline(), 'x')
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    await userEvent.type(headline(), 'y')
    await act(async () => { (fail as unknown as () => void)() })
    await waitFor(() => expect(status().textContent).toMatch(/saved, but it could not be loaded/))
    const dirty = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(dirty)
    expect(dirty.defaultPrevented).toBe(true)
  })

  it('W-2: in a reload state the sheet is read-only and attaches are gone or disabled', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(unknown500())
    let context: ComposerSlotContext | null = null
    mount({ publishPanel: c => { context = c; return <p>panel</p> } })
    await userEvent.type(headline(), 'x')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reload page' })).toBeTruthy())
    expect(headline().readOnly).toBe(true)
    expect(screen.queryByRole('button', { name: /Releasing as/ })).toBeNull()
    const body = screen.getByTestId('release-body-editable')
    expect(body.getAttribute('contenteditable')).toBe('false')
    expect(body.getAttribute('tabindex')).toBe('0')
    expect(body.getAttribute('aria-labelledby')).toBeTruthy()
    expect((context as unknown as ComposerSlotContext).locked).toBe(true)
    expect(screen.queryByTestId('image-input')).toBeNull()
    const pdf = screen.queryByTestId('pdf-input') as HTMLInputElement | null
    expect(pdf === null || pdf.disabled).toBe(true)
  })

  it('W-3: focus stays on the button when Retry becomes Reload page', async () => {
    markers.session = 'sess-a'
    markers.page = 'sess-a'
    vi.spyOn(api, 'put').mockRejectedValueOnce(axiosError(503))
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    await userEvent.type(headline(), '!')
    const retry = await screen.findByRole('button', { name: 'Retry' })
    markers.session = 'sess-b'
    await userEvent.click(retry)
    const reload = await screen.findByRole('button', { name: 'Reload page' })
    expect(reload).toBe(retry)
    expect(document.activeElement).toBe(reload)
  })

  it('S-6: a Retry-After timer that fires after the sheet went to reload sends nothing', async () => {
    markers.session = 'sess-a'
    markers.page = 'sess-a'
    const put = vi.spyOn(api, 'put').mockRejectedValue(failure(429, null, { 'retry-after': '1' }))
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    await userEvent.type(headline(), '!')
    await waitFor(() => expect(status().textContent).toMatch(/Trying again shortly/))
    markers.session = 'sess-b'
    await waitFor(
      () => expect(status().textContent).toMatch(/signed in as someone else/),
      { timeout: 3000 },
    )
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(put).toHaveBeenCalledTimes(1)
  })

  it('S-6: the unmount flush sends nothing in a reload state', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValue(unknown500())
    const view = mount()
    await userEvent.type(headline(), 'x')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reload page' })).toBeTruthy())
    view.unmount()
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(post).toHaveBeenCalledTimes(1)
  })
})

describe('re-review 2: uploads and organizations', () => {
  it('W-1: an image upload sends nothing once another tab signed in as someone else', async () => {
    markers.session = 'sess-a'
    markers.page = 'sess-a'
    mount()
    markers.session = 'sess-b'
    await userEvent.upload(
      screen.getByTestId('image-input'),
      new File([new Uint8Array(900)], 'm.png', { type: 'image/png' }),
    )
    expect((await screen.findByTestId('image-refusal')).textContent).toMatch(/signed in as someone else/)
    expect(uploadStart).not.toHaveBeenCalled()
    expect(screen.queryByRole('textbox', { name: 'Description of image 1' })).toBeNull()
  })

  it('W-1: a PDF attach sends nothing either', async () => {
    const post = vi.spyOn(api, 'post')
    markers.session = 'sess-a'
    markers.page = 'sess-a'
    mount()
    markers.session = 'sess-b'
    await userEvent.upload(
      screen.getByTestId('pdf-input'),
      new File([new Uint8Array(900)], 'r.pdf', { type: 'application/pdf' }),
    )
    expect((await screen.findAllByText(/signed in as someone else/)).length).toBeGreaterThan(0)
    expect(post).not.toHaveBeenCalled()
  })

  it('S-7: a draft whose organization is not in the list says so instead of silently not saving', async () => {
    const put = vi.spyOn(api, 'put')
    const other = [MOCK_KESTREL_ORG, MOCK_HARBOR_ORG]
      .filter(o => o.personaId !== MOCK_RETURNED_RELEASE_AUTHOR.orgPersonaId)
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR, orgs: other })
    await userEvent.type(headline(), '!')
    await waitFor(() => expect(status().textContent).toMatch(/can no longer release as/))
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeTruthy()
    expect(put).not.toHaveBeenCalled()
  })
})

describe('W-5: copy that matches what happens', () => {
  it('a 503 with no Retry-After points at Retry; it does not promise a resume', async () => {
    vi.spyOn(api, 'put').mockRejectedValueOnce(axiosError(503))
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    await userEvent.type(headline(), '!')
    await waitFor(() => expect(status().textContent).toMatch(/Choose Retry/))
    expect(status().textContent).not.toMatch(/shortly|resumes/)
  })

  it('a 429 with Retry-After says it will try again shortly (a timer really is armed)', async () => {
    const put = vi.spyOn(api, 'put')
      .mockRejectedValueOnce(failure(429, null, { 'retry-after': '1' }))
      .mockResolvedValue(reply({ ...MOCK_RETURNED_RELEASE_AUTHOR, version: 9 }))
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    await userEvent.type(headline(), '!')
    await waitFor(() => expect(status().textContent).toMatch(/Trying again shortly/))
    expect(put).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(put.mock.calls.length).toBeGreaterThanOrEqual(2), { timeout: 3000 })
    await waitFor(() => expect(status().textContent).toMatch(/^Saved at/))
  })

  it('announces only the buttons the conflict prompt shows', async () => {
    vi.spyOn(api, 'put').mockRejectedValueOnce(failure(409, { title: 'Conflict' }))
    vi.spyOn(api, 'get').mockRejectedValue(failure(500))
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    await userEvent.type(headline(), '!')
    await screen.findByTestId('conflict-prompt')
    const live = screen.getByTestId('autosave-live').textContent ?? ''
    expect(live).toMatch(/could not be loaded/)
    expect(live).not.toMatch(/keep yours/i)
    await userEvent.click(screen.getByRole('button', { name: 'Try loading their version again' }))
    await waitFor(() => expect(screen.getByTestId('autosave-live').textContent).toMatch(/still could not/))
  })

  it('a reloaded copy that turns out to be locked is announced without Keep mine', async () => {
    vi.spyOn(api, 'put').mockRejectedValueOnce(failure(409, { title: 'Conflict' }))
    const get = vi.spyOn(api, 'get').mockRejectedValue(failure(500))
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    await userEvent.type(headline(), '!')
    await screen.findByTestId('conflict-prompt')
    get.mockResolvedValue(reply({ ...MOCK_RETURNED_RELEASE_AUTHOR, state: 'published', version: 9 }))
    await userEvent.click(screen.getByRole('button', { name: 'Try loading their version again' }))
    await waitFor(() => expect(screen.getByTestId('autosave-live').textContent)
      .toMatch(/can no longer be edited here/))
    expect(screen.getByTestId('autosave-live').textContent).not.toMatch(/Keep mine/)
    expect(screen.queryByRole('button', { name: 'Keep mine' })).toBeNull()
  })

  it('announces a locked copy without naming Keep mine', async () => {
    const theirs = { ...MOCK_RETURNED_RELEASE_AUTHOR, state: 'published' as const, version: 9 }
    vi.spyOn(api, 'put').mockRejectedValueOnce(failure(409, { title: 'Conflict', item: theirs }))
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    await userEvent.type(headline(), '!')
    await screen.findByTestId('conflict-prompt')
    const live = screen.getByTestId('autosave-live').textContent ?? ''
    expect(live).toMatch(/can no longer be edited/)
    expect(live).not.toMatch(/keep yours/i)
  })
})

describe('S-1 / S-2: refusals are not re-sent by a blur; a blank first save resets', () => {
  it('blur does not re-send a refused body; only Retry does', async () => {
    const put = vi.spyOn(api, 'put').mockRejectedValueOnce(failure(400))
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    await userEvent.type(headline(), '!')
    await waitFor(() => expect(status().textContent).toMatch(/Not saved/))
    const calls = put.mock.calls.length
    await userEvent.click(headline())
    await userEvent.tab()
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(put.mock.calls.length).toBe(calls)
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(status().textContent).toMatch(/^Saved at/))
  })

  it('a failed first save followed by clearing the sheet goes back to idle and unguarded', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(failure(400))
    mount()
    await userEvent.type(headline(), 'x')
    await waitFor(() => expect(status().textContent).toMatch(/Not saved/))
    await userEvent.clear(headline())
    await waitFor(() => expect(status().textContent).not.toMatch(/Not saved/))
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })
})

describe('W-7: a new image without a description is held and counted', () => {
  it('counts it for the publish slot, from a real upload', async () => {
    let context: ComposerSlotContext | null = null
    mount({ publishPanel: c => { context = c; return <p>panel</p> } })
    expect((context as unknown as ComposerSlotContext).heldImageCount).toBe(0)
    await userEvent.upload(screen.getByTestId('image-input'), new File([new Uint8Array(900)], 'm.png', { type: 'image/png' }))
    await screen.findByRole('textbox', { name: 'Description of image 1' })
    expect((context as unknown as ComposerSlotContext).heldImageCount).toBe(1)
    await userEvent.type(screen.getByRole('textbox', { name: 'Description of image 1' }), 'A map')
    await waitFor(() => expect((context as unknown as ComposerSlotContext).heldImageCount).toBe(0))
  })

  it('the press mock refuses a PUT that changes the org (a real wire check)', async () => {
    const body = {
      orgPersonaId: [MOCK_KESTREL_ORG, MOCK_HARBOR_ORG]
        .find(o => o.personaId !== MOCK_RETURNED_RELEASE_AUTHOR.orgPersonaId)?.personaId,
      headline: 'h',
      bodyHtml: '',
      contact: null,
      dateline: null,
      imageMediaIds: [],
      images: [],
      version: MOCK_RETURNED_RELEASE_AUTHOR.version,
    }
    const { withPressMock } = await import('../../mocks')
    await expect(
      api.put(`/press/releases/${MOCK_RETURNED_RELEASE_AUTHOR.id}`, body, withPressMock()),
    ).rejects.toMatchObject({ response: { status: 400 } })
  })
})

describe('S-3: copyable in reload', () => {
  it('an image description is read-only (not disabled) and the body has a tab stop', async () => {
    const withImage = {
      ...MOCK_RETURNED_RELEASE_AUTHOR,
      media: [{
        id: 'img-1', kind: 'image' as const, role: 'inline' as const, url: '/mock-media/x.jpg',
        posterUrl: null, contentType: 'image/jpeg', width: 10, height: 10, durationSec: null,
        alt: 'A road', caption: null,
      }],
    }
    vi.spyOn(api, 'put').mockRejectedValue(failure(500, { id: '../x' }))
    mount({ initialRelease: withImage })
    const field = screen.getByRole('textbox', { name: 'Description of image 1' }) as HTMLInputElement
    expect(field.readOnly).toBe(false)
    markers.page = 'a'
    markers.session = 'b'
    await userEvent.type(headline(), '!')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reload page' })).toBeTruthy())
    expect(field.readOnly).toBe(true)
    expect(field.disabled).toBe(false)
    field.focus()
    expect(document.activeElement).toBe(field)
    // Set by the editor's own effect, a tick after the sheet locks.
    await waitFor(() => expect(screen.getByTestId('release-body-editable').getAttribute('tabindex'))
      .toBe('0'))
  })
})

describe('W-1 / W-6: the leave guard', () => {
  it('only the first save\'s own REPLACE is exempt; Back onto that entry is not', () => {
    const adopted = { pathname: '/press/compose/r1', state: { adoptedDraft: true } }
    expect(isAdoptionOfOwnDraft('REPLACE', '/press/compose', adopted)).toBe(true)
    expect(isAdoptionOfOwnDraft('POP', '/press/compose/r2', adopted)).toBe(false)
    expect(isAdoptionOfOwnDraft('PUSH', '/press/compose', adopted)).toBe(false)
    expect(isAdoptionOfOwnDraft('REPLACE', '/press/compose/r2', adopted)).toBe(false)
    expect(isAdoptionOfOwnDraft('REPLACE', '/press/compose', { ...adopted, state: null })).toBe(false)
  })

  async function mountRouted(entries: string[], index = entries.length - 1) {
    const client = newClient()
    const router = createMemoryRouter([
      {
        path: '/press/*',
        element: <><Link to="/social">go</Link><PressChannel options={{ compose: { debounceMs: 15 } }} /></>,
      },
      { path: '/social', element: <p>social page</p> },
    ], { initialEntries: entries, initialIndex: index })
    render(
      <QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>,
    )
    return router
  }

  it('with a held image (guard active) the first save still reaches /press/compose/{id}, unguarded', async () => {
    const router = await mountRouted(['/press/compose'])
    await userEvent.upload(await screen.findByTestId('image-input'), new File([new Uint8Array(900)], 'm.png', { type: 'image/png' }))
    await screen.findByRole('textbox', { name: 'Description of image 1' })
    await userEvent.type(headline(), 'Road closed')
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/press\/compose\/.+/))
    expect(screen.queryByTestId('unsaved-guard')).toBeNull()
    // Leaving for another page IS guarded while the image has no description.
    await userEvent.click(screen.getByRole('link', { name: 'go' }))
    expect(await screen.findByTestId('unsaved-guard')).toBeTruthy()
    expect(router.state.location.pathname).toMatch(/^\/press\/compose\/.+/)
  })

  it('Stay returns focus to the link that asked to leave', async () => {
    const router = await mountRouted(['/press/compose'])
    await userEvent.upload(await screen.findByTestId('image-input'), new File([new Uint8Array(900)], 'm.png', { type: 'image/png' }))
    await screen.findByRole('textbox', { name: 'Description of image 1' })
    await userEvent.click(screen.getByRole('link', { name: 'go' }))
    const guard = await screen.findByTestId('unsaved-guard')
    await userEvent.click(within(guard).getByRole('button', { name: 'Stay on the sheet' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', { name: 'go' })))
    expect(router.state.location.pathname).toMatch(/^\/press\/compose/)
  })

  it('Back onto an adopted-draft entry is a real arrival: focus moves to the page heading', async () => {
    const router = await mountRouted(['/press/compose'])
    await userEvent.type(await screen.findByRole('textbox', { name: 'Headline' }), 'x')
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/press\/compose\/.+/))
    expect(document.activeElement).toBe(headline())
    const adoptedPath = router.state.location.pathname
    // Another release (its read is stubbed), then Back onto the adopted entry.
    const realGet = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation((url, config) => (
      String(url).includes('/press/releases/')
        ? Promise.resolve(reply({ ...MOCK_RETURNED_RELEASE_AUTHOR, id: 'other-1' }))
        : realGet(url, config)
    ))
    await act(async () => { await router.navigate('/press/compose/other-1') })
    await waitFor(() => expect(headline().value).toBe(MOCK_RETURNED_RELEASE_AUTHOR.headline))
    await act(async () => { await router.navigate(-1) })
    await waitFor(() => expect(router.state.location.pathname).toBe(adoptedPath))
    await waitFor(
      () => expect(document.activeElement?.tagName).toMatch(/^H[1-6]$/),
      { timeout: 1500 },
    )
  })
})

describe('story 08: a refused publish where only an image description differs', () => {
  it('counts as unsaved, so leaving warns', async () => {
    const image = {
      id: 'media-1', kind: 'image' as const, url: '/mock-media/a.jpg', width: 1, height: 1,
      alt: 'Map north',
      role: 'inline' as const, posterUrl: null, contentType: 'image/jpeg', durationSec: null, caption: null,
    }
    const mine = { ...MOCK_RETURNED_RELEASE_AUTHOR, media: [image] }
    let context: ComposerSlotContext | null = null
    renderWithProviders(
      <ReleaseComposer
        orgs={[MOCK_HARBOR_ORG]}
        initialRelease={mine}
        publishPanel={next => {
          context = next
          return null
        }}
      />,
    )
    act(() => (context as unknown as ComposerSlotContext).reportConflict({
      ...mine, version: mine.version + 1, media: [{ ...image, alt: 'Map south' }],
    }))
    await screen.findByTestId('conflict-prompt')
    const leave = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leave)
    expect(leave.defaultPrevented).toBe(true)
  })
})

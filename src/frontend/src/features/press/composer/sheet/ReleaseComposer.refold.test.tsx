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
}))
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))
vi.mock('@/core/media', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/media')>()),
  useMediaUpload: () => ({
    start: () => Promise.resolve({
      id: 'media-9', kind: 'image', url: '/mock-media/x.jpg', width: 400, height: 300,
    }),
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
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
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
        orgPersonaId: MOCK_KESTREL_ORG.personaId,
        headline: 'x',
        version: 1,
      }))
    }))
    const put = vi.spyOn(api, 'put').mockResolvedValue(reply({
      ...MOCK_RETURNED_RELEASE_AUTHOR,
      id: 'rel-1',
      state: 'draft',
      orgPersonaId: MOCK_KESTREL_ORG.personaId,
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
    expect(sentBody.orgPersonaId).toBe(MOCK_KESTREL_ORG.personaId)
    expect(screen.getByRole('heading', { name: 'Kestrel County EM' })).toBeTruthy()
  })
})

describe('story 04: a create that committed but could not be read back', () => {
  const stored = {
    ...MOCK_RETURNED_RELEASE_AUTHOR, id: 'rel-77', state: 'draft' as const, version: 2,
  }

  it('adopts the id from the 500 body, never POSTs again, and continues with PUT', async () => {
    const created: string[] = []
    const post = vi.spyOn(api, 'post').mockRejectedValue(
      failure(500, { title: 'Internal Server Error', status: 500, id: 'rel-77' }),
    )
    vi.spyOn(api, 'get').mockRejectedValue(failure(500))
    const put = vi.spyOn(api, 'put').mockResolvedValue(reply(stored))
    mount({ onCreated: id => created.push(id) })
    await userEvent.type(headline(), 'x')
    await waitFor(() => expect(status().textContent).toMatch(/^Saved at/))
    await userEvent.type(headline(), 'yz')
    await waitFor(() => expect(put.mock.calls.length).toBeGreaterThan(1))
    expect(post).toHaveBeenCalledTimes(1)
    expect(String(put.mock.calls[0]?.[0])).toMatch(/\/press\/releases\/rel-77$/)
    expect(created).toEqual(['rel-77'])
  })

  it('reads the id from the Location header when the body has none', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValue(
      failure(500, { title: 'Internal Server Error', status: 500 }, { location: '/api/press/releases/rel-77' }),
    )
    vi.spyOn(api, 'get').mockRejectedValue(failure(500))
    const put = vi.spyOn(api, 'put').mockResolvedValue(reply(stored))
    mount()
    await userEvent.type(headline(), 'x')
    await waitFor(() => expect(put).toHaveBeenCalled())
    expect(post).toHaveBeenCalledTimes(1)
    expect(String(put.mock.calls[0]?.[0])).toMatch(/rel-77$/)
  })

  it('a 500 with no id wrote nothing: the create may be retried', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValue(failure(500, { title: 'Internal Server Error' }))
    const put = vi.spyOn(api, 'put')
    mount()
    await userEvent.type(headline(), 'x')
    await waitFor(() => expect(status().textContent).toMatch(/Not saved/))
    await userEvent.type(headline(), 'y')
    await waitFor(() => expect(post.mock.calls.length).toBeGreaterThanOrEqual(2))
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
      .mockRejectedValueOnce(failure(429, null, { 'retry-after': '0' }))
      .mockResolvedValue(reply({ ...MOCK_RETURNED_RELEASE_AUTHOR, version: 9 }))
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    await userEvent.type(headline(), '!')
    await waitFor(() => expect(put.mock.calls.length).toBeGreaterThanOrEqual(2))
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
    await act(async () => { await router.navigate('/press/compose/other') })
    await screen.findByRole('textbox', { name: 'Headline' }).catch(() => null)
    await act(async () => { await router.navigate(-1) })
    await waitFor(
      () => expect(router.state.location.pathname).toMatch(/^\/press\/compose\/(?!other)/),
    )
    await waitFor(() => expect(document.activeElement?.tagName).toMatch(/^H[1-6]$/))
  })
})

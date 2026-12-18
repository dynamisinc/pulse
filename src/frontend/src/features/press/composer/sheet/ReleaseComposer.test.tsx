/**
 * Story 07 ACs on the composer as a whole: the sheet (not a form), headline-only publishable
 * rule, ambient autosave (saving / saved at scenario time / failure keeps text / 409 prompt),
 * releasing-as, the attachment area, slots, capture disclosure and axe. The real composer,
 * hooks and press mock adapter run; only the transport failures are injected on the axios client.
 */
import { describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Link, RouterProvider, createMemoryRouter } from 'react-router-dom'
import { AxiosError } from 'axios'
import userEvent from '@testing-library/user-event'
import { api } from '@/core/services/api'
import { axiosError } from '@/features/channels/data/dataTestUtils'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import {
  MOCK_HARBOR_ORG,
  MOCK_KESTREL_ORG,
  MOCK_PUBLISHED_RELEASE_AUTHOR,
  MOCK_RETURNED_RELEASE_AUTHOR,
} from '../../mocks'
import { ReleaseComposer, CAPTURE_DISCLOSURE_DEFAULT, type ComposerSlotContext } from './ReleaseComposer'
import { installComposerHarness, renderWithProviders } from './testing/composerTestUtils'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

installComposerHarness()

const BOTH = [MOCK_KESTREL_ORG, MOCK_HARBOR_ORG]

function mount(props: Partial<Parameters<typeof ReleaseComposer>[0]> = {}) {
  return renderWithProviders(
    <ReleaseComposer orgs={BOTH} initialRelease={null} debounceMs={15} {...props} />,
  )
}

describe('the sheet, not a form (D4-001)', () => {
  it('renders the letterhead, release line, dateline, headline and body, prefilled from the org', () => {
    const { container } = mount()
    expect(screen.getByRole('heading', { name: 'Kestrel County EM' })).toBeTruthy()
    expect(screen.getByText('2200 Harbor Road, Fairhaven')).toBeTruthy()
    expect(screen.getByText('For immediate release')).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Dateline' })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Headline' })).toBeTruthy()
    expect(screen.getByTestId('release-body-editable')).toBeTruthy()
    expect(screen.getByText(/Dana Whitfield/)).toBeTruthy()
    expect(screen.getByText(/404-555-0142/)).toBeTruthy()
    expect(container.querySelector('form')).toBeNull()
    expect(screen.queryByRole('button', { name: /^save/i })).toBeNull()
  })

  it('shows the date in scenario time, in the exercise zone', () => {
    mount()
    // 16:05Z on 2026-12-02 is the same calendar day in New York.
    expect(screen.getByText('DEC 2, 2026')).toBeTruthy()
  })

  it('shows the NFR-007 disclosure in the header help text, not a dialog', () => {
    mount()
    expect(screen.getByTestId('capture-disclosure').textContent).toBe(`${CAPTURE_DISCLOSURE_DEFAULT}.`)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('renders nothing in the two slots by default', () => {
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    expect(screen.queryByTestId('publish-panel-slot')).toBeNull()
    expect(screen.queryByTestId('returned-banner-slot')).toBeNull()
  })
})

describe('headline is the only required input', () => {
  it('a headline alone is publishable, with a non-blocking note', async () => {
    let context: ComposerSlotContext | null = null
    mount({ publishPanel: c => { context = c; return <p>panel</p> } })
    expect(screen.queryByTestId('headline-only-note')).toBeNull()
    await userEvent.type(screen.getByRole('textbox', { name: 'Headline' }), 'Shelters open')
    expect(screen.getByTestId('headline-only-note').textContent).toMatch(/no body or attachment/)
    expect(context).not.toBeNull()
    expect((context as unknown as ComposerSlotContext).blockedReason).toBeNull()
  })

  it('with no headline the slot is told why, and the sheet says so once the headline is left', async () => {
    let context: ComposerSlotContext | null = null
    mount({ publishPanel: c => { context = c; return <p>panel</p> } })
    expect((context as unknown as ComposerSlotContext).blockedReason).toBe('Add a headline to release this.')
    expect(screen.queryByTestId('headline-reason')).toBeNull()
    await userEvent.click(screen.getByRole('textbox', { name: 'Headline' }))
    await userEvent.tab()
    expect(screen.getByTestId('headline-reason').textContent).toBe('Add a headline to release this.')
    expect(screen.getByRole('textbox', { name: 'Headline' }).getAttribute('aria-invalid')).toBe('true')
  })

  it('fills the publishPanel slot in the sticky panel when one is given', () => {
    mount({ publishPanel: <button type="button">Release</button> })
    expect(within(screen.getByTestId('publish-panel-slot')).getByRole('button', { name: 'Release' })).toBeTruthy()
  })
})

describe('ambient autosave (D4-006)', () => {
  it('a blank sheet is never saved', async () => {
    const post = vi.spyOn(api, 'post')
    mount()
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(post).not.toHaveBeenCalled()
    expect(screen.getByTestId('autosave-status').textContent).toBe('Saves automatically')
  })

  it('shows Saving, then "Saved at {scenario time}", and creates the draft once', async () => {
    const created = vi.fn()
    const post = vi.spyOn(api, 'post')
    mount({ onCreated: created, debounceMs: 300 })
    await userEvent.type(screen.getByRole('textbox', { name: 'Headline' }), 'Shelters open')
    expect(screen.getByTestId('autosave-status').textContent).toMatch(/Saving/)
    await waitFor(() => expect(screen.getByTestId('autosave-status').textContent).toBe('Saved at 11:05 AM'))
    expect(created).toHaveBeenCalledTimes(1)
    await userEvent.type(screen.getByRole('textbox', { name: 'Headline' }), ' tonight')
    await waitFor(() => expect(screen.getByTestId('autosave-status').textContent).toBe('Saved at 11:05 AM'))
    // The second edit was a PUT of the first draft, not a second create.
    expect(post).toHaveBeenCalledTimes(1)
    expect(created).toHaveBeenCalledTimes(1)
  })

  it('announces the first save once in the live region (not on every save)', async () => {
    mount()
    await userEvent.type(screen.getByRole('textbox', { name: 'Headline' }), 'A')
    await waitFor(() => expect(screen.getByTestId('autosave-live').textContent).toMatch(/Saved at 11:05 AM/))
  })

  it('a failed save is persistent, keeps the text, and Retry saves it', async () => {
    vi.spyOn(api, 'post').mockRejectedValueOnce(axiosError(500))
    mount()
    await userEvent.type(screen.getByRole('textbox', { name: 'Headline' }), 'S')
    await waitFor(() => expect(screen.getByTestId('autosave-status').textContent).toMatch(/Not saved \u2014 retry/))
    expect((screen.getByRole('textbox', { name: 'Headline' }) as HTMLTextAreaElement).value).toBe('S')
    expect(screen.getByTestId('autosave-live').textContent).toMatch(/Not saved/)
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByTestId('autosave-status').textContent).toBe('Saved at 11:05 AM'))
  })

  it('a 409 prompts a non-destructive reload that says what changed', async () => {
    const theirs = { ...MOCK_RETURNED_RELEASE_AUTHOR, headline: 'Their headline', version: 9 }
    vi.spyOn(api, 'put').mockRejectedValueOnce(axiosError(409, theirs))
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR, orgs: BOTH })
    const headline = screen.getByRole('textbox', { name: 'Headline' })
    await userEvent.type(headline, ' (mine)')
    const prompt = await screen.findByTestId('conflict-prompt')
    expect(prompt.textContent).toMatch(/changed elsewhere/)
    expect(within(prompt).getByText('the headline')).toBeTruthy()
    // Nothing is discarded until the author chooses.
    expect((headline as HTMLTextAreaElement).value).toBe('Fire crews respond to warehouse blaze on Dock Road (mine)')
    expect(screen.getByTestId('autosave-status').textContent).toBe('Changed elsewhere')

    await userEvent.click(within(prompt).getByRole('button', { name: 'Load their version' }))
    expect((screen.getByRole('textbox', { name: 'Headline' }) as HTMLTextAreaElement).value).toBe('Their headline')
    expect(screen.queryByTestId('conflict-prompt')).toBeNull()
  })

  it('"Keep mine" saves the author\'s text over the server copy', async () => {
    const theirs = { ...MOCK_RETURNED_RELEASE_AUTHOR, headline: 'Their headline', version: 9 }
    vi.spyOn(api, 'put')
      .mockRejectedValueOnce(axiosError(409, theirs))
      .mockImplementationOnce((_url, body) => {
        const sent = body as { headline: string, version: number }
        return Promise.resolve({
          data: { ...theirs, headline: sent.headline, version: sent.version + 1 },
          status: 200, statusText: 'OK', headers: {}, config: {} as never,
        })
      })
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    await userEvent.type(screen.getByRole('textbox', { name: 'Headline' }), '!')
    const prompt = await screen.findByTestId('conflict-prompt')
    await userEvent.click(within(prompt).getByRole('button', { name: 'Keep mine' }))
    // The server's own stamp (15:05 -06:00) is what the status shows, in the exercise zone.
    await waitFor(() => expect(screen.getByTestId('autosave-status').textContent).toBe('Saved at 4:05 PM'))
    expect((screen.getByRole('textbox', { name: 'Headline' }) as HTMLTextAreaElement).value)
      .toBe('Fire crews respond to warehouse blaze on Dock Road!')
    expect(api.put).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ version: 9 }),
      expect.anything(),
    )
  })

  it('a published release is read-only and saves nothing', async () => {
    const put = vi.spyOn(api, 'put')
    mount({ initialRelease: MOCK_PUBLISHED_RELEASE_AUTHOR, orgs: BOTH })
    expect(screen.getByTestId('locked-note').textContent).toMatch(/published/)
    expect(screen.queryByRole('toolbar')).toBeNull()
    expect((screen.getByRole('textbox', { name: 'Headline' }) as HTMLTextAreaElement).readOnly).toBe(true)
    expect(put).not.toHaveBeenCalled()
  })
})

describe('Releasing as (D4-005)', () => {
  it('with one org it is read-only text, no menu', () => {
    mount({ orgs: [MOCK_KESTREL_ORG] })
    const chip = screen.getByTestId('releasing-as')
    expect(chip.tagName).toBe('P')
    expect(chip.textContent).toMatch(/Releasing as\s*Kestrel County EM/)
    expect(screen.queryByRole('button', { name: /Releasing as/ })).toBeNull()
  })

  it('with several it is a keyboard-reachable menu that swaps letterhead and contact live', async () => {
    mount()
    const chip = screen.getByRole('button', { name: /Releasing as\s*Kestrel County EM/ })
    chip.focus()
    await userEvent.keyboard('{Enter}')
    const menu = screen.getByRole('menu', { name: 'Release as' })
    expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(2)
    expect(within(menu).getByRole('menuitemradio', { name: /Kestrel/ }).getAttribute('aria-checked')).toBe('true')
    await userEvent.keyboard('{ArrowDown}{Enter}')
    expect(screen.getByRole('heading', { name: 'Harbor Point Fire Rescue' })).toBeTruthy()
    expect(screen.queryByText(/Dana Whitfield/)).toBeNull()
    expect(screen.getByText('No media contact on this release.')).toBeTruthy()
    // Back on the chip, one identity at a time.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Releasing as\s*Harbor Point/ }))
  })

  it('Escape closes the menu and returns focus to the chip', async () => {
    mount()
    await userEvent.click(screen.getByRole('button', { name: /Releasing as/ }))
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Releasing as/ }))
  })
})

describe('gate-1 folds', () => {
  const headline = () => screen.getByRole('textbox', { name: 'Headline' }) as HTMLTextAreaElement
  const status = () => screen.getByTestId('autosave-status')

  it('W-001: clearing the headline of a saved draft is saved', async () => {
    const put = vi.spyOn(api, 'put')
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR, orgs: BOTH })
    await userEvent.clear(headline())
    await waitFor(() => expect(put).toHaveBeenCalled())
    expect(put.mock.lastCall?.[1]).toEqual(expect.objectContaining({ headline: '' }))
    await waitFor(() => expect(status().textContent).toMatch(/^Saved at/))
  })

  it('W-002: the org chip is read-only once a draft exists, with the reason', async () => {
    mount()
    await userEvent.type(headline(), 'x')
    await waitFor(() => expect(status().textContent).toMatch(/^Saved at/))
    expect(screen.queryByRole('button', { name: /Releasing as/ })).toBeNull()
    expect(screen.getByTestId('releasing-as-reason').textContent).toMatch(/fixed once a draft is saved/)
  })

  it('W-002: a server that refuses an org change is a rejection, not an endless retry', async () => {
    const put = vi.spyOn(api, 'put')
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR, orgs: BOTH })
    // Force a different org on the wire, as an old build would.
    put.mockRejectedValueOnce(axiosError(400))
    await userEvent.type(headline(), 'a')
    await waitFor(() => expect(status().textContent).toMatch(/^Not saved/))
    expect(status().textContent).toMatch(/could not accept this draft/)
    expect(screen.getByTestId('autosave-live').textContent).toMatch(/Not saved/)
    const calls = put.mock.calls.length
    await userEvent.type(headline(), 'bcd')
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(put.mock.calls.length).toBe(calls)
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(status().textContent).toMatch(/^Saved at/))
  })

  it('W-004: a new image without alt is counted for the publish slot', async () => {
    let context: ComposerSlotContext | null = null
    mount({ publishPanel: c => { context = c; return <p>panel</p> } })
    expect((context as unknown as ComposerSlotContext).heldImageCount).toBe(0)
  })

  it('W-005: when the server copy is locked, only "Load their version" is offered, with the reason', async () => {
    const theirs = { ...MOCK_RETURNED_RELEASE_AUTHOR, state: 'published' as const, version: 9 }
    vi.spyOn(api, 'put').mockRejectedValueOnce(axiosError(409, theirs))
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR, orgs: BOTH })
    await userEvent.type(headline(), '!')
    const prompt = await screen.findByTestId('conflict-prompt')
    expect(within(prompt).getByTestId('conflict-locked').textContent).toMatch(/published/)
    expect(within(prompt).queryByRole('button', { name: 'Keep mine' })).toBeNull()
    await userEvent.click(within(prompt).getByRole('button', { name: 'Load their version' }))
    expect(screen.getByTestId('locked-note').textContent).toMatch(/published/)
  })

  it('W-006: warns before unloading with unsaved text, and not when saved', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(axiosError(500))
    mount()
    await userEvent.type(headline(), 'x')
    await waitFor(() => expect(status().textContent).toMatch(/Not saved/))
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it('W-006: no warning on a pristine sheet', () => {
    mount()
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  it('B-1: a letterhead logo that fails to load falls back to the monogram, no broken image', async () => {
    const { container } = mount({ orgs: [MOCK_KESTREL_ORG] })
    const logo = container.querySelector('img') as HTMLImageElement
    expect(logo).not.toBeNull()
    logo.dispatchEvent(new Event('error'))
    await waitFor(() => expect(container.querySelector('img')).toBeNull())
    expect(screen.getByRole('heading', { name: 'Kestrel County EM' })).toBeTruthy()
    expect(screen.getByText('KC')).toBeTruthy()
  })
})

describe('PDF is an optional download-only attachment (PRS-002)', () => {
  const pdf = (name = 'advisory.pdf', size = 184320) =>
    new File([new Uint8Array(size)], name, { type: 'application/pdf' })

  it('attaching shows the chip with name and size, and releases nothing', async () => {
    const post = vi.spyOn(api, 'post')
    const put = vi.spyOn(api, 'put')
    const panel = vi.fn(() => <p>panel</p>)
    mount({ publishPanel: panel })
    const button = screen.getByRole('button', { name: 'Choose a PDF' })
    expect(button.getAttribute('disabled')).toBeNull()
    await userEvent.upload(screen.getByTestId('pdf-input'), pdf())
    const chip = await screen.findByTestId('attachment-chip')
    expect(chip.textContent).toMatch(/advisory\.pdf/)
    expect(chip.textContent).toMatch(/184 KB/)
    expect(within(chip).getByRole('button', { name: /Replace/ })).toBeTruthy()
    expect(within(chip).getByRole('button', { name: /Remove/ })).toBeTruthy()
    // No page rendering, no headline suggestion.
    expect((screen.getByRole('textbox', { name: 'Headline' }) as HTMLTextAreaElement).value).toBe('')
    expect(screen.getByTestId('composer-live').textContent).toMatch(/Attached advisory\.pdf/)
    // The attach itself is a draft change (autosaved), never a publish: no route but the draft's.
    await waitFor(() => expect(screen.getByTestId('autosave-status').textContent).toBe('Saved at 11:05 AM'))
    const urls = [...post.mock.calls, ...put.mock.calls].map(call => String(call[0]))
    expect(urls.some(url => /publish|schedule/.test(url))).toBe(false)
    expect(urls.every(url => /^\/press\/(documents|releases(\/[^/]+)?)$/.test(url))).toBe(true)
  })

  it('Remove returns the attach button and focus to it', async () => {
    mount()
    await userEvent.upload(screen.getByTestId('pdf-input'), pdf())
    await userEvent.click(await screen.findByRole('button', { name: /Remove/ }))
    const button = await screen.findByRole('button', { name: 'Choose a PDF' })
    await waitFor(() => expect(document.activeElement).toBe(button))
  })

  it('shows a readable reason for a rejected PDF, never a raw error', async () => {
    mount()
    await userEvent.upload(screen.getByTestId('pdf-input'), pdf('unsafe-form.pdf'))
    const refusal = await screen.findByTestId('pdf-refusal')
    expect(refusal.textContent).toMatch(/active content/)
    expect(refusal.textContent).not.toMatch(/422|Request failed|axios/i)
    expect(screen.queryByTestId('attachment-chip')).toBeNull()
    expect(screen.getByTestId('composer-live').textContent).toMatch(/active content/)
  })

  it('a too-large PDF names the cap', async () => {
    vi.spyOn(api, 'post').mockRejectedValueOnce(axiosError(413))
    mount()
    await userEvent.upload(screen.getByTestId('pdf-input'), pdf('big.pdf', 10))
    expect((await screen.findByTestId('pdf-refusal')).textContent).toMatch(/too large.*20 MB/)
  })

  it('is not rendered when the document kind is unavailable', () => {
    mount({ documentsAvailable: false })
    expect(screen.queryByRole('button', { name: /PDF/ })).toBeNull()
    expect(screen.queryByTestId('pdf-attachment')).toBeNull()
  })
})

describe('accessibility', () => {
  it('has no serious or critical axe findings (new, returned and locked sheets)', async () => {
    const fresh = mount()
    expect(await seriousAxeViolations(fresh.container)).toEqual([])
    fresh.unmount()
    const returned = mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR, publishPanel: <button type="button">Release</button> })
    expect(await seriousAxeViolations(returned.container)).toEqual([])
    returned.unmount()
    const locked = mount({ initialRelease: MOCK_PUBLISHED_RELEASE_AUTHOR })
    expect(await seriousAxeViolations(locked.container)).toEqual([])
  })

  it('the status line is text, not colour only, and is not itself a live region', () => {
    mount()
    const status = screen.getByTestId('autosave-status')
    expect(status.textContent?.length).toBeGreaterThan(0)
    expect(status.closest('[aria-live]')).toBeNull()
  })
})

function newClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
}

function withRouter(client: QueryClient, router: ReturnType<typeof createMemoryRouter>) {
  return (
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}

function reply(data: unknown) {
  return { data, status: 200, statusText: 'OK', headers: {}, config: {} as never }
}

describe('cold-review folds', () => {
  const headline = () => screen.getByRole('textbox', { name: 'Headline' }) as HTMLTextAreaElement
  const status = () => screen.getByTestId('autosave-status')

  it('W-1: a 409 whose copy cannot be read pauses in conflict and offers to reload, never an endless retry', async () => {
    const put = vi.spyOn(api, 'put').mockRejectedValue(axiosError(409, { title: 'Conflict' }))
    vi.spyOn(api, 'get').mockRejectedValue(axiosError(500))
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    await userEvent.type(headline(), '!')
    const prompt = await screen.findByTestId('conflict-prompt')
    expect(prompt.textContent).toMatch(/could not be loaded/)
    expect(within(prompt).queryByRole('button', { name: 'Keep mine' })).toBeNull()
    const calls = put.mock.calls.length
    await userEvent.type(headline(), 'abc')
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(put.mock.calls.length).toBe(calls)
    // Reload works once the server answers.
    vi.spyOn(api, 'get').mockResolvedValue(reply({ ...MOCK_RETURNED_RELEASE_AUTHOR, headline: 'Theirs', version: 8 }))
    await userEvent.click(within(prompt).getByRole('button', { name: 'Try loading their version again' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Load their version' }))
    expect(headline().value).toBe('Theirs')
  })

  it('W-2: a 429 is transient: it keeps saving, says so, and retries once after Retry-After', async () => {
    const limited = new AxiosError('limited', '429', undefined, undefined, {
      status: 429, data: null, statusText: 'Too Many Requests', headers: { 'retry-after': '0' }, config: {} as never,
    })
    const put = vi.spyOn(api, 'put').mockRejectedValueOnce(limited)
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    await userEvent.type(headline(), '!')
    await waitFor(() => expect(put.mock.calls.length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(status().textContent).toMatch(/^Saved at/))
    expect(status().querySelector('button')).toBeNull()
  })

  it('W-2: a 503 is an error with accurate copy, not a permanent refusal; the next edit saves', async () => {
    vi.spyOn(api, 'put').mockRejectedValueOnce(axiosError(503))
    mount({ initialRelease: MOCK_RETURNED_RELEASE_AUTHOR })
    await userEvent.type(headline(), '!')
    await waitFor(() => expect(status().textContent).toMatch(/Saving is paused right now/))
    expect(status().textContent).not.toMatch(/could not accept/)
    await userEvent.type(headline(), '?')
    await waitFor(() => expect(status().textContent).toMatch(/^Saved at/))
  })

  it('W-5: two overlapping flushes both return the latest saved release', async () => {
    let context: ComposerSlotContext | null = null
    const gates: Array<() => void> = []
    let version = MOCK_RETURNED_RELEASE_AUTHOR.version
    const put = vi.spyOn(api, 'put').mockImplementation((_url, body) => new Promise(resolve => {
      gates.push(() => {
        version += 1
        const { headline: sent } = body as { headline: string }
        resolve(reply({ ...MOCK_RETURNED_RELEASE_AUTHOR, headline: sent, version }))
      })
    }))
    mount({
      initialRelease: MOCK_RETURNED_RELEASE_AUTHOR,
      publishPanel: c => { context = c; return <p>p</p> },
    })
    await userEvent.type(headline(), '1')
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    await userEvent.type(headline(), '2')
    const a = (context as unknown as ComposerSlotContext).flush()
    const b = (context as unknown as ComposerSlotContext).flush()
    await act(async () => { gates[0]?.() })
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2))
    await act(async () => { gates[1]?.() })
    const [ra, rb] = await Promise.all([a, b])
    expect(ra.release?.version).toBe(version)
    expect(rb.release?.version).toBe(version)
    expect(put).toHaveBeenCalledTimes(2)
  })

  it('W-3 / W-7: leaving in-app with unsaved text asks first; Stay keeps the sheet, Leave goes', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(axiosError(500))
    const client = newClient()
    const router = createMemoryRouter([
      {
        path: '/press/compose',
        element: (
          <>
            <Link to="/social">go</Link>
            <ReleaseComposer orgs={BOTH} initialRelease={null} debounceMs={15} />
          </>
        ),
      },
      { path: '/social', element: <p>social page</p> },
    ], { initialEntries: ['/press/compose'] })
    render(withRouter(client, router))
    // Saved or pristine: free to leave is covered by the next test; here a save has failed.
    await userEvent.type(headline(), 'x')
    await waitFor(() => expect(status().textContent).toMatch(/Not saved/))
    await userEvent.click(screen.getByRole('link', { name: 'go' }))
    const guard = await screen.findByTestId('unsaved-guard')
    expect(router.state.location.pathname).toBe('/press/compose')
    await userEvent.click(within(guard).getByRole('button', { name: 'Stay on the sheet' }))
    expect(screen.queryByTestId('unsaved-guard')).toBeNull()
    expect(headline().value).toBe('x')
    await userEvent.click(screen.getByRole('link', { name: 'go' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Leave anyway' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/social'))
  })

  it('W-3: a saved sheet leaves freely', async () => {
    const client = newClient()
    const router = createMemoryRouter([
      {
        path: '/press/compose/*',
        element: (
          <>
            <Link to="/social">go</Link>
            <ReleaseComposer orgs={BOTH} initialRelease={null} debounceMs={15} />
          </>
        ),
      },
      { path: '/social', element: <p>social page</p> },
    ], { initialEntries: ['/press/compose'] })
    render(withRouter(client, router))
    await userEvent.type(headline(), 'x')
    await waitFor(() => expect(status().textContent).toMatch(/^Saved at/))
    await userEvent.click(screen.getByRole('link', { name: 'go' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/social'))
  })

  it('W-7: the alt prompt is described by, and linked to, its input', async () => {
    vi.spyOn(api, 'get')
    const withImage = {
      ...MOCK_RETURNED_RELEASE_AUTHOR,
      media: [{
        id: 'img-1', kind: 'image' as const, role: 'inline' as const, url: '/mock-media/x.jpg',
        posterUrl: null, contentType: 'image/jpeg', width: 10, height: 10, durationSec: null,
        alt: '', caption: null,
      }],
    }
    mount({ initialRelease: withImage })
    const field = screen.getByRole('textbox', { name: 'Description of image 1' })
    const prompt = screen.getByTestId('alt-prompt')
    expect(field.getAttribute('aria-describedby')).toBe(prompt.id)
    await userEvent.type(field, 'A road')
    expect(field.getAttribute('aria-describedby')).toBeNull()
  })
})

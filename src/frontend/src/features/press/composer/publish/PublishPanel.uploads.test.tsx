/**
 * Story 08: nothing is released while a file is still uploading (it would go out without the
 * attachment, or with the one being replaced), and an upload that settles after the sheet has
 * locked changes nothing. The real composer, attach areas, panel and press mock run; the PDF
 * request and the image upload hook are held by hand.
 */
import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { api } from '@/core/services/api'
import { MOCK_KESTREL_ORG, MOCK_PUBLISHED_RELEASE_AUTHOR } from '../../mocks'
import { ReleaseComposer, type ComposerSlotContext } from '../sheet/ReleaseComposer'
import { installComposerHarness, renderWithProviders } from '../sheet/testing/composerTestUtils'
import { PublishPanel } from './PublishPanel'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

const image = vi.hoisted(() => ({ finish: () => {} }))
vi.mock('@/core/media', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/media')>()
  return {
    ...actual,
    useMediaUpload: () => ({
      start: () => new Promise(resolve => {
        image.finish = () => resolve({
          id: 'media-9', kind: 'image', url: '/mock-media/x.jpg', width: 400, height: 300,
        })
      }),
      state: 'idle',
      progress: 0,
      cancel: () => {},
    }),
  }
})

installComposerHarness()

const WAITING = 'An attachment is still uploading. Wait for it to finish.'
const panel = () => within(screen.getByTestId('publish-panel'))
const primary = (name = 'Publish to the wire') => panel().getByRole('button', { name })
const pdf = (name: string) => new File(['%PDF-1.7'], name, { type: 'application/pdf' })

/** Holds `POST /press/documents` until the returned function is called. */
function holdDocuments() {
  const real = api.post.bind(api)
  const gate = { finish: () => {}, holding: false }
  const post = vi.spyOn(api, 'post').mockImplementation(async (url, body, config) => {
    if (url === '/press/documents' && gate.holding) {
      await new Promise<void>(resolve => { gate.finish = resolve })
    }
    return real(url, body, config)
  })
  return { gate, post }
}

function mount(capture?: (context: ComposerSlotContext) => void) {
  return renderWithProviders(
    <ReleaseComposer
      orgs={[MOCK_KESTREL_ORG]}
      initialRelease={null}
      debounceMs={15}
      publishPanel={context => {
        capture?.(context)
        return <PublishPanel context={context} previewDebounceMs={20} />
      }}
    />,
  )
}

async function headlineAndSave() {
  await userEvent.type(screen.getByRole('textbox', { name: 'Headline' }), 'Shelters open')
  await waitFor(() => expect(screen.getByTestId('autosave-status').textContent).toMatch(/^Saved/))
}

function expectBlocked(name?: string) {
  const button = primary(name)
  expect(button.getAttribute('aria-disabled')).toBe('true')
  const reason = document.getElementById(button.getAttribute('aria-describedby') ?? '')
  expect(reason?.textContent).toBe(WAITING)
}

const verbs = (calls: readonly (readonly unknown[])[]) =>
  calls.filter(call => /\/(publish|schedule)$/.test(String(call[0])))

describe('nothing is released while a file is uploading', () => {
  it('blocks Publish and Schedule while a PDF uploads, then releases with it', async () => {
    const { gate, post } = holdDocuments()
    mount()
    await headlineAndSave()
    gate.holding = true
    await userEvent.upload(screen.getByTestId('pdf-input'), pdf('plan.pdf'))
    expectBlocked()
    await userEvent.click(primary())
    expect(screen.queryByRole('dialog')).toBeNull()
    await userEvent.click(panel().getByRole('radio', { name: /Embargo until/ }))
    expectBlocked('Schedule release')
    await userEvent.click(panel().getByRole('radio', { name: 'Release now' }))
    expect(verbs(post.mock.calls)).toEqual([])
    await act(async () => gate.finish())
    await waitFor(() => expect(primary().getAttribute('aria-disabled')).toBe('false'))
    expect(screen.getByTestId('attachment-chip').textContent).toContain('plan.pdf')
  })

  it('blocks during a Replace, so the old PDF is never released in the new one\'s place', async () => {
    const { gate, post } = holdDocuments()
    mount()
    await headlineAndSave()
    await userEvent.upload(screen.getByTestId('pdf-input'), pdf('old.pdf'))
    await screen.findByTestId('attachment-chip')
    gate.holding = true
    fireEvent.change(screen.getByTestId('pdf-input'), { target: { files: [pdf('new.pdf')] } })
    expectBlocked()
    await userEvent.click(primary())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(verbs(post.mock.calls)).toEqual([])
    await act(async () => gate.finish())
    await waitFor(() => expect(primary().getAttribute('aria-disabled')).toBe('false'))
  })

  it('unblocks when the upload is cancelled', async () => {
    const { gate } = holdDocuments()
    mount()
    await headlineAndSave()
    gate.holding = true
    await userEvent.upload(screen.getByTestId('pdf-input'), pdf('plan.pdf'))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(primary().getAttribute('aria-disabled')).toBe('false')
  })

  it('blocks while an image uploads', async () => {
    const { post } = holdDocuments()
    mount()
    await headlineAndSave()
    await userEvent.upload(
      screen.getByTestId('image-input'),
      new File([new Uint8Array(10)], 'map.png', { type: 'image/png' }),
    )
    expectBlocked()
    await userEvent.click(primary())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(verbs(post.mock.calls)).toEqual([])
    await act(async () => image.finish())
    await waitFor(() => expect(primary().getAttribute('aria-disabled')).toBe('false'))
  })

  it('stays blocked between the files of one pick', async () => {
    mount()
    await headlineAndSave()
    const png = (name: string) => new File([new Uint8Array(10)], name, { type: 'image/png' })
    await userEvent.upload(screen.getByTestId('image-input'), [png('one.png'), png('two.png')])
    const first = image.finish
    await act(async () => first())
    await waitFor(() => expect(image.finish).not.toBe(first))
    expectBlocked()
    await act(async () => image.finish())
    await waitFor(() => expect(primary().getAttribute('aria-disabled')).toBe('false'))
  })

  it.each(['pdf', 'image'] as const)(
    'a %s upload settling before the locked sheet re-renders changes nothing',
    async kind => {
      const { gate } = holdDocuments()
      let context: ComposerSlotContext | undefined
      mount(next => { context = next })
      await headlineAndSave()
      gate.holding = true
      await userEvent.upload(
        screen.getByTestId(`${kind}-input`),
        kind === 'pdf'
          ? pdf('late.pdf')
          : new File([new Uint8Array(10)], 'late.png', { type: 'image/png' }),
      )
      // One act: no commit happens between the publish landing and the upload settling.
      await act(async () => {
        context?.adoptRelease({
          ...MOCK_PUBLISHED_RELEASE_AUTHOR,
          id: context.release?.id ?? '',
          headline: 'Shelters open',
        })
        if (kind === 'pdf') gate.finish()
        else image.finish()
        await new Promise(resolve => setTimeout(resolve, 100))
      })
      expect(screen.queryByTestId('attachment-chip')).toBeNull()
      expect(screen.queryByRole('list', { name: 'Images' })).toBeNull()
      const leave = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(leave)
      expect(leave.defaultPrevented).toBe(false)
    },
  )

  it('refuses at confirm when an upload started after the sheet opened', async () => {
    const { gate, post } = holdDocuments()
    mount()
    await headlineAndSave()
    await userEvent.click(primary())
    const dialog = await screen.findByRole('dialog')
    gate.holding = true
    fireEvent.change(screen.getByTestId('pdf-input'), { target: { files: [pdf('late.pdf')] } })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Publish now' }))
    expect((await screen.findByTestId('publish-problem')).textContent)
      .toBe(`${WAITING} Nothing was sent.`)
    expect(verbs(post.mock.calls)).toEqual([])
  })

  it('an upload that settles after the sheet locked changes nothing', async () => {
    const { gate, post } = holdDocuments()
    const put = vi.spyOn(api, 'put')
    let context: ComposerSlotContext | undefined
    mount(next => { context = next })
    await headlineAndSave()
    gate.holding = true
    await userEvent.upload(screen.getByTestId('pdf-input'), pdf('late.pdf'))
    await userEvent.upload(
      screen.getByTestId('image-input'),
      new File([new Uint8Array(10)], 'late.png', { type: 'image/png' }),
    )
    // Published from elsewhere while both are in flight.
    const writes = put.mock.calls.length
    act(() => context?.adoptRelease({
      ...MOCK_PUBLISHED_RELEASE_AUTHOR,
      id: context?.release?.id ?? '',
      headline: 'Shelters open',
    }))
    await act(async () => {
      gate.finish()
      image.finish()
    })
    await waitFor(() => expect(context?.uploading).toBe(false))
    expect(screen.queryByTestId('attachment-chip')).toBeNull()
    expect(screen.queryByRole('list', { name: 'Images' })).toBeNull()
    expect(screen.getByTestId('composer-live').textContent).not.toMatch(/Attached|Image added/)
    expect(put.mock.calls.length).toBe(writes)
    expect(verbs(post.mock.calls)).toEqual([])
  })
})

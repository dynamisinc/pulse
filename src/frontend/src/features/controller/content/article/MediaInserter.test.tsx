/**
 * features/controller/content/article/MediaInserter.test.tsx
 * ---------------------------------------------------------------------------
 * Hero and inline media through the editor contract: upload via the console's own upload client
 * (`uploadPickedMedia`, faked), choose from the library (the real picker over the mock library),
 * the
 * write-body shape the article descriptor expects (`heroMediaId` + a role 'hero' media entry; a
 * role 'inline' entry + a body `<figure>`), required alt text, and the two labelled disabled
 * entries.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderRunSheet } from '../../runSheet/runSheetTestHarness'
import { fakeFile, installFakeUploader } from '@/test/fakeMediaUploader'
import { resetMockMediaRegistry } from '@/core/media/mockMediaRegistry'
import { uploadPickedMedia } from '@/core/media/uploadMedia'
import { resetContentMock } from '../contentMock'
import { articleReadiness } from './articleModel'
import { ArticleHost, articleDraft, editorOf, heldDraft, newsOutlet } from './articleTestKit'

vi.mock('@/core/media/uploadMedia', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/media/uploadMedia')>()
  return { ...actual, uploadPickedMedia: vi.fn() }
})
vi.mock('@/features/controller/access/useCanControl', () => ({
  useCanControl: () => true,
  useCanEditContent: () => true,
  useCanStaffPost: () => true,
  useCanStaffPin: () => true,
}))

let uploader: ReturnType<typeof installFakeUploader>

beforeEach(() => {
  resetContentMock()
  resetMockMediaRegistry()
  uploader = installFakeUploader(vi.mocked(uploadPickedMedia))
})

async function mount(bodyHtml = '<p>Body</p>') {
  const outlet = await newsOutlet()
  const view = renderRunSheet(
    <ArticleHost outlet={outlet} initial={articleDraft(outlet, { bodyHtml })} />,
  )
  const editor = await editorOf()
  return { ...view, editor }
}

/** Presses the Upload button (which sets the target) and then picks `file` in the file dialog. */
const choose = (file: File, button: 'Upload hero' | 'Upload and insert figure' = 'Upload hero') => {
  fireEvent.click(screen.getByRole('button', { name: button }))
  fireEvent.change(screen.getByTestId('article-media-file'), { target: { files: [file] } })
}

describe('hero media', () => {
  it('uploads through the console upload client and writes heroMediaId plus a hero entry', async () => {
    await mount()
    choose(fakeFile('flood.jpg', 'image/jpeg'))
    expect(uploader.pending).toHaveLength(1)
    uploader.byName('flood.jpg').progress(0.5)
    expect((await screen.findByTestId('article-media-status')).textContent).toBe('Uploading 50%')
    const asset = uploader.byName('flood.jpg').resolve()

    await waitFor(() => expect(heldDraft().heroMediaId).toBe(asset.id))
    expect(heldDraft().media).toEqual([{ mediaId: asset.id, role: 'hero', alt: null }])
  })

  it('needs alt text: readiness is blocked until it is written, and the field says so', async () => {
    await mount()
    choose(fakeFile('flood.jpg', 'image/jpeg'))
    const asset = uploader.byName('flood.jpg').resolve()
    await waitFor(() => expect(heldDraft().heroMediaId).toBe(asset.id))

    expect(articleReadiness(heldDraft())).toEqual({
      ready: false,
      message: expect.stringContaining('alt text'),
    })
    const alt = screen.getByRole('textbox', { name: /Alt text for hero/ })
    expect(alt.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText(/Required\. Describe it/)).toBeTruthy()

    fireEvent.change(alt, { target: { value: 'A flooded road' } })
    expect(heldDraft().media).toEqual([{ mediaId: asset.id, role: 'hero', alt: 'A flooded road' }])
    expect(articleReadiness(heldDraft())).toEqual({ ready: true })
  })

  it('replaces the hero (never two) and removes it', async () => {
    await mount()
    choose(fakeFile('one.jpg', 'image/jpeg'))
    const first = uploader.byName('one.jpg').resolve()
    await waitFor(() => expect(heldDraft().heroMediaId).toBe(first.id))
    choose(fakeFile('two.jpg', 'image/jpeg'))
    const second = uploader.byName('two.jpg').resolve()
    await waitFor(() => expect(heldDraft().heroMediaId).toBe(second.id))
    expect(heldDraft().media.filter(entry => entry.role === 'hero')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: /^Remove hero/ }))
    expect(heldDraft().heroMediaId).toBeNull()
    expect(heldDraft().media).toEqual([])
  })

  it('a failed upload is words plus an icon in an alert, and changes nothing', async () => {
    await mount()
    choose(fakeFile('bad.jpg', 'image/jpeg'))
    uploader.byName('bad.jpg').fail(new Error('That file type is not accepted.'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('That file type is not accepted.')
    expect(alert.querySelector('svg')).not.toBeNull()
    expect(heldDraft().heroMediaId).toBeNull()
  })

  it('cancels an upload in flight', async () => {
    await mount()
    choose(fakeFile('slow.jpg', 'image/jpeg'))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel upload' }))
    expect(uploader.byName('slow.jpg').aborted).toBe(true)
    expect(heldDraft().heroMediaId).toBeNull()
  })

  it('chooses a hero from the library', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Hero from library' }))
    const tile = await screen.findByRole('option', { name: /flood/i })
    fireEvent.click(tile)
    await waitFor(() => expect(heldDraft().heroMediaId).toBe('mock-media-canned-flood'))
    expect(heldDraft().media).toEqual([{ mediaId: 'mock-media-canned-flood', role: 'hero', alt: null }])
  })
})

describe('inline figures', () => {
  it('uploads, adds an inline entry and inserts a figure into the body', async () => {
    await mount()
    choose(fakeFile('road.jpg', 'image/jpeg'), 'Upload and insert figure')
    const asset = uploader.byName('road.jpg').resolve()
    await waitFor(() => expect(heldDraft().media).toHaveLength(1))
    expect(heldDraft().media).toEqual([{ mediaId: asset.id, role: 'inline', alt: null }])
    expect(heldDraft().bodyHtml).toContain(
      `<figure data-media-id="${asset.id}"><figcaption></figcaption></figure>`,
    )
    expect(heldDraft().heroMediaId).toBeNull()
  })

  it('removing the media entry removes its figure from the body', async () => {
    await mount()
    choose(fakeFile('road.jpg', 'image/jpeg'), 'Upload and insert figure')
    const asset = uploader.byName('road.jpg').resolve()
    await waitFor(() => expect(heldDraft().media).toHaveLength(1))
    expect(heldDraft().bodyHtml).toContain('<figure')

    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Remove inline ${asset.id}`) }))
    expect(heldDraft().media).toEqual([])
    expect(heldDraft().bodyHtml).not.toContain('<figure')
  })
})

describe('entries that are not built yet', () => {
  it('shows the Beat asset picker as a disabled, labelled entry, and the post embed as disabled', async () => {
    await mount()
    const beat = screen.getByRole('button', { name: 'Beat asset (Coming with E9)' }) as HTMLButtonElement
    expect(beat.disabled).toBe(true)
    expect((screen.getByRole('button', { name: /Embed a Pulse post/ }) as HTMLButtonElement).disabled)
      .toBe(true)
  })
})

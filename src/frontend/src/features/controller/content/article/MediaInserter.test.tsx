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
import { fakeFile, installFakeUploader } from '@/test/fakeMediaUploader'
import { resetMockMediaRegistry } from '@/core/media/mockMediaRegistry'
import { uploadPickedMedia } from '@/core/media/uploadMedia'
import { resetContentMock } from '../contentMock'
import { articleReadiness } from './articleModel'
import { ArticleHost, articleDraft, editorOf, heldDraft, inEditor, newsOutlet, renderArticle } from './articleTestKit'
import { DUPLICATE_MESSAGE, LOCKED_UPLOAD_MESSAGE, PENDING_MESSAGE } from './MediaInserter'
import type { ContentWriteRequest } from '@/features/channels/contract'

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

async function mount(
  bodyHtml = '<p>Body</p>',
  more: Partial<ContentWriteRequest> = {},
  onChangeSpy?: (patch: unknown) => void,
) {
  const outlet = await newsOutlet()
  const view = renderArticle(
    <ArticleHost
      outlet={outlet}
      initial={articleDraft(outlet, { bodyHtml, ...more })}
      onChangeSpy={onChangeSpy}
    />,
  )
  const editor = await editorOf()
  return { ...view, editor }
}

/** Presses the Upload button (which sets the target) and then picks `file` in the file dialog. */
const choose = (file: File, button: 'Upload hero' | 'Upload and insert figure' = 'Upload hero') => {
  fireEvent.click(screen.getByRole('button', { name: button }))
  fireEvent.change(screen.getByTestId('article-media-file'), { target: { files: [file] } })
}

/** Types alt text into the pending field and presses Add. */
const addWithAlt = (alt: string) => {
  fireEvent.change(screen.getByRole('textbox', { name: /^Alt text for new/ }), { target: { value: alt } })
  fireEvent.click(screen.getByRole('button', { name: 'Add' }))
}

describe('hero media', () => {
  it('uploads through the console client; nothing reaches the draft until alt text is added', async () => {
    const spy = vi.fn()
    await mount('<p>Body</p>', {}, spy)
    choose(fakeFile('flood.jpg', 'image/jpeg'))
    uploader.byName('flood.jpg').progress(0.5)
    expect((await screen.findByTestId('article-media-status')).textContent).toBe('Uploading 50%')
    const asset = uploader.byName('flood.jpg').resolve()

    expect(await screen.findByTestId('article-media-pending')).toBeTruthy()
    expect(spy).not.toHaveBeenCalled()
    expect(heldDraft().heroMediaId).toBeNull()
    expect(heldDraft().media).toEqual([])

    addWithAlt('  A flooded road  ')
    await waitFor(() => expect(heldDraft().heroMediaId).toBe(asset.id))
    expect(heldDraft().media).toEqual([{ mediaId: asset.id, role: 'hero', alt: 'A flooded road' }])
    expect(screen.queryByTestId('article-media-pending')).toBeNull()
  })

  it('refuses to add without alt text (button or Enter) and writes nothing', async () => {
    const spy = vi.fn()
    await mount('<p>Body</p>', {}, spy)
    choose(fakeFile('flood.jpg', 'image/jpeg'))
    uploader.byName('flood.jpg').resolve()
    await screen.findByTestId('article-media-pending')
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    const field = screen.getByRole('textbox', { name: /^Alt text for new/ })
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText(/Alt text is required before it can be added/)).toBeTruthy()
    fireEvent.change(field, { target: { value: '   ' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(spy).not.toHaveBeenCalled()
    expect(heldDraft().media).toEqual([])

    fireEvent.change(field, { target: { value: 'A road' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(heldDraft().media).toHaveLength(1))
    expect(heldDraft().media[0]?.alt).toBe('A road')
  })

  it('Discard drops the pending asset without touching the draft', async () => {
    const spy = vi.fn()
    await mount('<p>Body</p>', {}, spy)
    choose(fakeFile('flood.jpg', 'image/jpeg'))
    uploader.byName('flood.jpg').resolve()
    await screen.findByTestId('article-media-pending')
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(screen.queryByTestId('article-media-pending')).toBeNull()
    expect(spy).not.toHaveBeenCalled()
  })

  it('shows a will-not-save warning tied to the field when an entry\'s alt is emptied', async () => {
    await mount('<p>Body</p>', {
      heroMediaId: 'hero-1',
      media: [{ mediaId: 'hero-1', role: 'hero', alt: 'A flooded road' }],
    })
    const alt = screen.getByRole('textbox', { name: /Alt text for hero/ })
    expect(alt.getAttribute('aria-invalid')).toBe('false')
    fireEvent.change(alt, { target: { value: '' } })
    const field = screen.getByRole('textbox', { name: /Alt text for hero/ })
    expect(field.getAttribute('aria-invalid')).toBe('true')
    const described = document.getElementById(field.getAttribute('aria-describedby') ?? '')
    expect(described?.textContent).toContain('Will not save')
    expect(described?.querySelector('svg')).not.toBeNull()
  })

  it('replaces the hero (never two) and removes it', async () => {
    await mount()
    choose(fakeFile('one.jpg', 'image/jpeg'))
    const first = uploader.byName('one.jpg').resolve()
    await screen.findByTestId('article-media-pending')
    addWithAlt('one')
    await waitFor(() => expect(heldDraft().heroMediaId).toBe(first.id))
    choose(fakeFile('two.jpg', 'image/jpeg'))
    const second = uploader.byName('two.jpg').resolve()
    await screen.findByTestId('article-media-pending')
    addWithAlt('two')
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

  it('chooses a hero from the library, then alt text', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Hero from library' }))
    fireEvent.click(await screen.findByRole('option', { name: /flood/i }))
    await screen.findByTestId('article-media-pending')
    expect(heldDraft().heroMediaId).toBeNull()
    addWithAlt('Canned flood')
    await waitFor(() => expect(heldDraft().heroMediaId).toBe('mock-media-canned-flood'))
    expect(heldDraft().media)
      .toEqual([{ mediaId: 'mock-media-canned-flood', role: 'hero', alt: 'Canned flood' }])
  })

  it('shows a heroMediaId that has no hero entry, with its alt field, and fixes it on typing', async () => {
    await mount('<p>Body</p>', { heroMediaId: 'orphan-hero', media: [] })
    const alt = screen.getByRole('textbox', { name: /Alt text for hero/ })
    expect(alt.getAttribute('aria-invalid')).toBe('true')
    expect(articleReadiness(heldDraft())).toEqual({
      ready: false,
      message: expect.stringContaining('alt text'),
    })
    fireEvent.change(alt, { target: { value: 'Now described' } })
    expect(heldDraft().media).toEqual([{ mediaId: 'orphan-hero', role: 'hero', alt: 'Now described' }])
    expect(articleReadiness(heldDraft())).toEqual({ ready: true })
  })
})

describe('inline figures', () => {
  it('adds the entry and the figure only after alt text, even into an empty body', async () => {
    const spy = vi.fn()
    await mount('', {}, spy)
    choose(fakeFile('road.jpg', 'image/jpeg'), 'Upload and insert figure')
    const asset = uploader.byName('road.jpg').resolve()
    await screen.findByTestId('article-media-pending')
    expect(spy).not.toHaveBeenCalled()
    addWithAlt('A road')
    await waitFor(() => expect(heldDraft().media).toHaveLength(1))
    expect(heldDraft().media).toEqual([{ mediaId: asset.id, role: 'inline', alt: 'A road' }])
    // The body was empty: the figure must still be saved (not dropped as "empty").
    expect(heldDraft().bodyHtml).toBe(
      `<figure data-media-id="${asset.id}"><figcaption></figcaption></figure>`,
    )
    expect(heldDraft().heroMediaId).toBeNull()
  })

  it('removing the media entry removes its figure from the body', async () => {
    await mount()
    choose(fakeFile('road.jpg', 'image/jpeg'), 'Upload and insert figure')
    const asset = uploader.byName('road.jpg').resolve()
    await screen.findByTestId('article-media-pending')
    addWithAlt('A road')
    await waitFor(() => expect(heldDraft().media).toHaveLength(1))
    expect(heldDraft().bodyHtml).toContain('<figure')

    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Remove inline ${asset.id}`) }))
    expect(heldDraft().media).toEqual([])
    expect(heldDraft().bodyHtml).not.toContain('<figure')
  })

  it('flags an entry with no figure, and a figure with no entry, each with a one-click fix', async () => {
    const { editor } = await mount('<p>x</p>', {
      media: [{ mediaId: 'unused-1', role: 'inline', alt: 'Unused' }],
    })
    expect(screen.getByTestId('article-media-unused').textContent).toMatch(/Not used in the body/)
    inEditor(() => {
      editor.commands.insertContentAt(
        editor.state.doc.content.size,
        '<figure data-media-id="ghost-9"><figcaption>c</figcaption></figure>',
      )
    })
    expect(screen.getByTestId('article-orphan-figure').textContent).toMatch(/no media entry/)
    fireEvent.click(screen.getByRole('button', { name: 'Remove figure ghost-9' }))
    expect(heldDraft().bodyHtml).not.toContain('ghost-9')
    expect(screen.queryByTestId('article-orphan-figure')).toBeNull()
  })

  it('a figure that comes back after Remove (an Undo, a paste) is flagged, never silent', async () => {
    const { editor } = await mount('<p>x</p>')
    choose(fakeFile('road.jpg', 'image/jpeg'), 'Upload and insert figure')
    const asset = uploader.byName('road.jpg').resolve()
    await screen.findByTestId('article-media-pending')
    addWithAlt('A road')
    await waitFor(() => expect(heldDraft().media).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Remove inline ${asset.id}`) }))
    expect(heldDraft().media).toEqual([])
    // What Undo of the figure's deletion does: the figure returns, its media entry does not.
    inEditor(() => {
      editor.commands.insertContentAt(
        editor.state.doc.content.size,
        `<figure data-media-id="${asset.id}"><figcaption></figcaption></figure>`,
      )
    })
    expect(heldDraft().bodyHtml).toContain('<figure')
    expect(screen.getByTestId('article-orphan-figure')).toBeTruthy()
  })
})

describe('alt text that sanitizes to nothing is not alt text (M1)', () => {
  it('refuses markup-only alt for a new asset, and empties it on an existing entry', async () => {
    const spy = vi.fn()
    await mount('<p>Body</p>', {
      heroMediaId: 'hero-1',
      media: [{ mediaId: 'hero-1', role: 'hero', alt: 'A flooded road' }],
    }, spy)
    choose(fakeFile('road.jpg', 'image/jpeg'), 'Upload and insert figure')
    uploader.byName('road.jpg').resolve()
    await screen.findByTestId('article-media-pending')
    addWithAlt('<b></b>')
    expect(spy).not.toHaveBeenCalled()
    expect(screen.getByText(/Alt text is required before it can be added/)).toBeTruthy()

    fireEvent.change(screen.getByRole('textbox', { name: /Alt text for hero/ }), {
      target: { value: '<b></b>' },
    })
    // Stored exactly as typed; judged empty where it matters (flag, readiness).
    expect(heldDraft().media[0]?.alt).toBe('<b></b>')
    expect(screen.getByRole('textbox', { name: /Alt text for hero/ }).getAttribute('aria-invalid'))
      .toBe('true')
    expect(articleReadiness(heldDraft()).ready).toBe(false)
  })

  it('typing markup then more text keeps every keystroke (the field never rewrites itself)', async () => {
    await mount('<p>Body</p>', {
      heroMediaId: 'hero-1',
      media: [{ mediaId: 'hero-1', role: 'hero', alt: 'x' }],
    })
    const field = () => screen.getByRole('textbox', { name: /Alt text for hero/ }) as HTMLInputElement
    for (const typed of ['<', '<b', '<b>', '<b> ', '<b> a', '<b> a ', '<b> a b']) {
      fireEvent.change(field(), { target: { value: typed } })
      expect(field().value).toBe(typed)
      expect(heldDraft().media[0]?.alt).toBe(typed)
    }
    expect(articleReadiness(heldDraft()).ready).toBe(true)
  })
})

describe('one pending asset at a time (M3)', () => {
  it('refuses a second asset while one waits for alt text, says why, and disables the pickers', async () => {
    await mount()
    choose(fakeFile('one.jpg', 'image/jpeg'))
    const first = uploader.byName('one.jpg').resolve()
    await screen.findByTestId('article-media-pending')
    const blocked = screen.getByTestId('article-media-blocked')
    for (const name of ['Upload hero', 'Hero from library', 'Upload and insert figure', 'Figure from library']) {
      const button = screen.getByRole('button', { name }) as HTMLButtonElement
      expect(button.disabled).toBe(true)
      expect(button.title).toBe(PENDING_MESSAGE)
      expect(button.getAttribute('aria-describedby')).toBe(blocked.id)
    }
    expect(screen.getByTestId('article-media-blocked').textContent).toBe(PENDING_MESSAGE)

    // A second upload that was already in flight finishes now: it must not replace the first.
    const slow = fakeFile('two.jpg', 'image/jpeg')
    fireEvent.change(screen.getByTestId('article-media-file'), { target: { files: [slow] } })
    uploader.byName('two.jpg').resolve()
    await waitFor(() => expect(screen.getByTestId('article-media-status').textContent)
      .toBe(PENDING_MESSAGE))
    expect(screen.getByTestId('article-media-pending').textContent).toContain(first.id)
  })
})

describe('inline figure placement (M2)', () => {
  it('goes after the block the cursor is in, not through it', async () => {
    const { editor } = await mount('<p>hello world</p>')
    inEditor(() => { editor.commands.setTextSelection(6) })
    choose(fakeFile('road.jpg', 'image/jpeg'), 'Upload and insert figure')
    const asset = uploader.byName('road.jpg').resolve()
    await screen.findByTestId('article-media-pending')
    addWithAlt('A road')
    await waitFor(() => expect(heldDraft().media).toHaveLength(1))
    expect(heldDraft().bodyHtml).toBe(
      `<p>hello world</p><figure data-media-id="${asset.id}"><figcaption></figcaption></figure>`,
    )
  })
})

describe('one asset, once', () => {
  it('refuses an asset already attached as inline when it is picked as hero, and the reverse', async () => {
    await mount()
    choose(fakeFile('road.jpg', 'image/jpeg'), 'Upload and insert figure')
    const asset = uploader.byName('road.jpg').resolve()
    await screen.findByTestId('article-media-pending')
    addWithAlt('A road')
    await waitFor(() => expect(heldDraft().media).toHaveLength(1))

    // The same asset as hero, via the library path (stage) with the same id.
    choose(fakeFile('road-again.jpg', 'image/jpeg'))
    uploader.byName('road-again.jpg').resolve({ id: asset.id })
    await waitFor(() => expect(screen.getByTestId('article-media-status').textContent)
      .toBe(DUPLICATE_MESSAGE))
    expect(screen.queryByTestId('article-media-pending')).toBeNull()
    expect(heldDraft().heroMediaId).toBeNull()
    expect(heldDraft().media).toHaveLength(1)
  })

  it('refuses a hero picked again as an inline figure, and the same hero twice', async () => {
    await mount()
    choose(fakeFile('one.jpg', 'image/jpeg'))
    const asset = uploader.byName('one.jpg').resolve()
    await screen.findByTestId('article-media-pending')
    addWithAlt('one')
    await waitFor(() => expect(heldDraft().heroMediaId).toBe(asset.id))

    choose(fakeFile('one-b.jpg', 'image/jpeg'), 'Upload and insert figure')
    uploader.byName('one-b.jpg').resolve({ id: asset.id })
    await waitFor(() => expect(screen.getByTestId('article-media-status').textContent)
      .toBe(DUPLICATE_MESSAGE))
    choose(fakeFile('one-c.jpg', 'image/jpeg'))
    uploader.byName('one-c.jpg').resolve({ id: asset.id })
    await waitFor(() => expect(screen.getByTestId('article-media-status').textContent)
      .toBe(DUPLICATE_MESSAGE))
    expect(heldDraft().media).toHaveLength(1)
  })
})

describe('locked while an upload is in flight', () => {
  it('cancels the upload, says so, and changes neither the draft nor the document', async () => {
    const spy = vi.fn()
    const { editor } = await mount('<p>Body</p>', {}, spy)
    choose(fakeFile('road.jpg', 'image/jpeg'), 'Upload and insert figure')
    const upload = uploader.byName('road.jpg')
    await screen.findByRole('button', { name: 'Cancel upload' })

    fireEvent.click(screen.getByTestId('host-lock'))
    await waitFor(() => expect(upload.aborted).toBe(true))
    expect(screen.getByTestId('article-media-status').textContent).toBe(LOCKED_UPLOAD_MESSAGE)
    upload.resolve()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(spy).not.toHaveBeenCalled()
    expect(editor.getHTML()).toBe('<p>Body</p>')
    expect(screen.queryByTestId('article-media-pending')).toBeNull()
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

/**
 * Story 07 AC "Image attachment": an image picked uploads through the existing media path, is
 * prompted for alt text (never blocking), and renders on the sheet with the exercise bands.
 * The upload hook is stubbed; type / size pre-flight (`validateMediaFile`) is the real one.
 */
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toWriteRequest, type SheetImage } from './draftModel'
import { MOCK_KESTREL_ORG } from '../../mocks'
import { ImageAttach } from './ImageAttach'

vi.mock('@/core/media', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/media')>()
  return {
    ...actual,
    useMediaUpload: () => ({
      start: () => Promise.resolve({ id: 'media-9', kind: 'image', url: '/mock-media/x.jpg', width: 400, height: 300 }),
      state: 'idle',
      progress: 0,
      cancel: () => {},
    }),
  }
})
vi.mock('@/core/media/player', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/media/player')>()
  return { ...actual, ExerciseBands: () => <span data-testid="exercise-bands" aria-hidden="true" /> }
})

function Host({ announce = vi.fn() }: { announce?: (text: string) => void }) {
  const [images, setImages] = useState<readonly SheetImage[]>([])
  return <ImageAttach images={images} onChange={setImages} onAnnounce={announce} />
}

const png = (name = 'map.png', size = 1000) => new File([new Uint8Array(size)], name, { type: 'image/png' })

describe('ImageAttach', () => {
  it('uploads a picked image, shows it inside the bands, and prompts (not blocks) for alt text', async () => {
    const announce = vi.fn()
    render(<Host announce={announce} />)
    await userEvent.upload(screen.getByTestId('image-input'), png())
    const field = await screen.findByRole('textbox', { name: 'Description of image 1' })
    expect(screen.getByTestId('exercise-bands')).toBeTruthy()
    expect(screen.getByTestId('alt-prompt').textContent).toMatch(/Add a description/)
    expect(announce).toHaveBeenCalledWith(expect.stringMatching(/Image added/))
    await userEvent.type(field, 'Shelter map')
    expect(screen.queryByTestId('alt-prompt')).toBeNull()
    expect(screen.getByRole('img', { name: 'Shelter map' })).toBeTruthy()
  })

  it('refuses a non-image with the media path\'s readable sentence', async () => {
    render(<Host />)
    const input = screen.getByTestId('image-input')
    await userEvent.upload(input, new File(['x'], 'notes.txt', { type: 'text/plain' }), { applyAccept: false })
    expect((await screen.findByTestId('image-refusal')).textContent).toMatch(/\S/)
    expect(screen.queryByRole('list', { name: 'Images' })).toBeNull()
  })

  it('removing an image returns focus to the add button', async () => {
    render(<Host />)
    await userEvent.upload(screen.getByTestId('image-input'), png())
    await userEvent.click(await screen.findByRole('button', { name: /Remove/ }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add an image' })))
  })
})

describe('what the sheet sends for images (story 04 contract: `images` with alt)', () => {
  const image = (over: Partial<SheetImage>): SheetImage => ({
    mediaId: 'm1', url: '/u', width: null, height: null, alt: '', ...over,
  })
  const fields = (images: SheetImage[]) => ({
    orgPersonaId: MOCK_KESTREL_ORG.personaId, headline: 'h', bodyHtml: '', dateline: '',
    contactOverride: null, document: null, images,
  })

  it('sends described images as { mediaId, alt }', () => {
    const body = toWriteRequest(fields([image({ alt: ' A map ' })]), MOCK_KESTREL_ORG, 0)
    expect(body.images).toEqual([{ mediaId: 'm1', alt: 'A map' }])
    expect(body.imageMediaIds).toEqual([])
  })

  it('S-002: a cleared alt on a saved image keeps its saved alt (held), never erased or dropped', () => {
    const body = toWriteRequest(
      fields([image({ mediaId: 'old', alt: '' })]),
      MOCK_KESTREL_ORG,
      3,
      new Map([['old', 'A saved map']]),
    )
    expect(body.images).toEqual([{ mediaId: 'old', alt: 'A saved map' }])
    expect(body.imageMediaIds).toEqual([])
  })

  it('keeps an undescribed image the server already holds in imageMediaIds, and holds back a new one', () => {
    const body = toWriteRequest(
      fields([image({ mediaId: 'old' }), image({ mediaId: 'new' })]),
      MOCK_KESTREL_ORG,
      3,
      new Map([['old', '']]),
    )
    expect(body.imageMediaIds).toEqual(['old'])
    expect(body.images).toEqual([])
    expect(body.version).toBe(3)
  })
})

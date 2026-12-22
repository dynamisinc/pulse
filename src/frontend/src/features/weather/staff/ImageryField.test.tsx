/**
 * Weather story 11, AC "Product editor" / "Forecast editor": imagery from the media library or an
 * upload, alt text REQUIRED before anything reaches the draft (NFR-001), image or video only, and
 * the write shape the weather descriptors expect (`heroMediaId` + a role 'hero' entry).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { fakeFile, installFakeUploader } from '@/test/fakeMediaUploader'
import { resetMockMediaRegistry } from '@/core/media/mockMediaRegistry'
import { uploadPickedMedia } from '@/core/media/uploadMedia'
import { renderRunSheet } from '@/features/controller/runSheet/runSheetTestHarness'
import { resetContentMock } from '@/features/controller/content/contentMock'
import { ProductEditor } from './ProductEditor'
import { ForecastEditor } from './ForecastEditor'
import { EditorHost, blank, heldDraft, weatherOutlet } from './staffTestKit'
import { validateProduct } from './model/productModel'

vi.mock('@/core/media/uploadMedia', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/media/uploadMedia')>()
  return { ...actual, uploadPickedMedia: vi.fn() }
})

let uploader: ReturnType<typeof installFakeUploader>

beforeEach(() => {
  resetContentMock()
  resetMockMediaRegistry()
  uploader = installFakeUploader(vi.mocked(uploadPickedMedia))
})

async function mount(kind: 'weather_product' | 'forecast', over = {}, host = {}) {
  const outlet = await weatherOutlet()
  renderRunSheet(
    <EditorHost
      Editor={kind === 'forecast' ? ForecastEditor : ProductEditor}
      kind={kind}
      initial={blank(kind, outlet, over)}
      outlet={outlet}
      {...host}
    />,
  )
  const testId = kind === 'forecast' ? 'forecast-imagery' : 'product-imagery'
  await screen.findByTestId(testId)
  return testId
}

describe.each([['weather_product'], ['forecast']] as const)('imagery on a %s', kind => {
  it('uploads through the console client; nothing reaches the draft until alt text is added', async () => {
    const testId = await mount(kind)
    fireEvent.click(screen.getByRole('button', { name: 'Upload imagery' }))
    fireEvent.change(screen.getByTestId(`${testId}-file`), { target: { files: [fakeFile('radar.png', 'image/png')] } })
    const asset = uploader.byName('radar.png').resolve()
    expect(await screen.findByTestId(`${testId}-pending`)).toBeInTheDocument()
    expect(heldDraft().heroMediaId).toBeNull()
    expect(heldDraft().media).toEqual([])

    const alt = screen.getByRole('textbox', { name: /^Alt text for new/ })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect(alt).toHaveAttribute('aria-invalid', 'true')
    expect(heldDraft().heroMediaId).toBeNull()

    fireEvent.change(alt, { target: { value: '  Radar loop, last hour  ' } })
    fireEvent.keyDown(alt, { key: 'Enter' })
    await waitFor(() => expect(heldDraft().heroMediaId).toBe(asset.id))
    expect(heldDraft().media).toEqual([{ mediaId: asset.id, role: 'hero', alt: 'Radar loop, last hour' }])
  })

  it('shows alt text for an existing image, warns when it is emptied, and can remove it', async () => {
    const testId = await mount(kind, { heroMediaId: 'm1', media: [{ mediaId: 'm1', role: 'hero', alt: 'Cone graphic' }] })
    const field = screen.getByRole('textbox', { name: /^Alt text for/ })
    expect(field).toHaveValue('Cone graphic')
    fireEvent.change(field, { target: { value: '' } })
    expect(await screen.findByText(/Will not save: alt text is required/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Remove imagery/ }))
    expect(heldDraft().heroMediaId).toBeNull()
    expect(heldDraft().media).toEqual([])
    expect(screen.getByTestId(testId)).toHaveTextContent('No imagery')
  })

  it('read-only: the imagery has no upload, library or remove control', async () => {
    await mount(kind, { heroMediaId: 'm1', media: [{ mediaId: 'm1', role: 'hero', alt: 'Cone graphic' }] }, { readOnly: true })
    expect(screen.queryByRole('button', { name: /Upload|library|Remove/i })).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /^Alt text for/ })).toHaveAttribute('readonly')
  })
})

describe('the shell refuses imagery with no alt text', () => {
  it('a product whose hero has no alt text is not ready to publish', () => {
    const problems = validateProduct({
      headline: 'H', outletId: 'o', bodyHtml: '', heroMediaId: 'm1',
      media: [{ mediaId: 'm1', role: 'hero', alt: '' }],
      payload: {},
    })
    expect(problems.map(problem => problem.field)).toContain('imagery')
  })
})

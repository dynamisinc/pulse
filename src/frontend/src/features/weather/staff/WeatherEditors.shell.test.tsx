/**
 * Weather story 11, AC "Registration" and "Staff world, inject, access": both editors INSIDE the
 * real F17 authoring shell over the in-memory content server. Importing `./register` is the
 * registration under test (the orchestrator adds its import to `editors.ts`). Covers: the
 * registry entries (`ownsDeliveryOptions` for the product only), "New" opening each editor, a
 * kind with no editor never crashing, saving with the contract's payload keys, `isReadyToPublish`
 * vetoing Publish with the same messages the editor shows, the shell hiding its generic alert /
 * post block for a product, and "Add to inject queue" being the shell's own control for both
 * kinds.
 */
import './register'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import type { ContentKind } from '@/features/channels/contract'
import { renderRunSheet } from '@/features/controller/runSheet/runSheetTestHarness'
import { ContentAuthoringShell } from '@/features/controller/content/ContentAuthoringShell'
import { contentMock, contentMockControls, resetContentMock } from '@/features/controller/content/contentMock'
import { getContentKindEditor } from '@/features/controller/content/kindEditors'
import { renderEditorView } from '@/features/controller/content/contentTestKit'
import {
  clearContentInjectAttachForTests,
  registerContentInjectAttach,
} from '@/features/controller/content/contentInjectSeam'
import { WEATHER_PRODUCT_PAYLOAD_KEYS } from '@/features/weather/contract'
import { ForecastEditor } from './ForecastEditor'
import { ProductEditor } from './ProductEditor'
import { forecastReadiness } from './model/forecastModel'
import { productReadiness } from './model/productModel'
import { blank, weatherOutlet } from './staffTestKit'

// Every switch ON (#936): these tests cover the full UI whatever `offeredFeatures.ts` says today.
vi.mock('@/core/config/offeredFeatures', async () =>
  (await import('@/test/offeredFeatures')).offeredFeaturesMock())

const access = vi.hoisted(() => ({ canControl: true }))
vi.mock('@/features/controller/access/useCanControl', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCanControl: () => access.canControl,
  useCanWriteChannelContent: () => access.canControl,
  useCanEditContent: () => access.canControl,
  useCanStaffPost: () => access.canControl,
  useCanStaffPin: () => access.canControl,
}))

beforeEach(() => {
  access.canControl = true
  resetContentMock()
  clearContentInjectAttachForTests()
})

const click = (testId: string): void => { fireEvent.click(screen.getByTestId(testId)) }
const set = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } })

describe('registration', () => {
  it('registers the product editor with ownsDeliveryOptions and the forecast editor without', () => {
    const product = getContentKindEditor('weather_product')
    expect(product?.component).toBe(ProductEditor)
    expect(product?.ownsDeliveryOptions).toBe(true)
    expect(product?.isReadyToPublish).toBe(productReadiness)
    const forecast = getContentKindEditor('forecast')
    expect(forecast?.component).toBe(ForecastEditor)
    expect(forecast?.ownsDeliveryOptions).toBe(false)
    expect(forecast?.isReadyToPublish).toBe(forecastReadiness)
  })

  it('a kind with no editor is simply undefined, never a crash', () => {
    expect(getContentKindEditor('not_a_kind' as ContentKind)).toBeUndefined()
  })

  it('importing the registration twice is harmless (same components)', async () => {
    await import('./register')
    expect(getContentKindEditor('weather_product')?.component).toBe(ProductEditor)
  })
})

describe('the shell opens the right editor', () => {
  it('New weather product and New forecast are enabled and open their editors', async () => {
    renderRunSheet(<ContentAuthoringShell />)
    await screen.findAllByTestId('content-row')
    const product = screen.getByTestId('new-kind-weather_product') as HTMLButtonElement
    expect(product.disabled).toBe(false)
    expect(product.textContent).not.toMatch(/No editor for this kind/)
    fireEvent.click(product)
    expect(await screen.findByTestId('product-editor')).toBeInTheDocument()
    expect(screen.queryByTestId('no-editor-row')).toBeNull()
    click('editor-back')
    const forecast = await screen.findByTestId('new-kind-forecast')
    expect((forecast as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(forecast)
    expect(await screen.findByTestId('forecast-editor')).toBeInTheDocument()
  })

  it('editing a saved product opens the editor with its values', async () => {
    const outlet = await weatherOutlet()
    const saved = await contentMock.create({
      ...blank('weather_product', outlet, { headline: 'Flood Watch for Harbor Point' }),
      payload: { productType: 'watch', hazard: 'flood', action: 'new', zoneSlugs: ['harbor-point'] },
    })
    await renderEditorView({ item: saved, kind: 'weather_product', outlets: [outlet] })
    expect(await screen.findByTestId('product-editor')).toBeInTheDocument()
    expect((screen.getByTestId('product-headline') as HTMLInputElement).value).toBe('Flood Watch for Harbor Point')
    expect((screen.getByTestId('product-type') as HTMLSelectElement).value).toBe('watch')
    expect((screen.getByTestId('product-hazard') as HTMLSelectElement).value).toBe('flood')
  })
})

describe('authoring through the shell', () => {
  it('saves a product with exactly the contract payload keys', async () => {
    const outlet = await weatherOutlet()
    await renderEditorView({ item: null, kind: 'weather_product', outlets: [outlet] })
    await screen.findByTestId('zone-kestrel-county-north')
    set('product-type', 'watch')
    set('product-hazard', 'tornado')
    fireEvent.click(screen.getByTestId('zone-kestrel-county-north'))
    set('product-effective', '2026-12-02T09:00')
    set('product-expires', '2026-12-02T14:00')
    set('product-headline', 'Tornado Watch for Northern Kestrel County until 2 PM')
    click('action-save')
    await waitFor(() => {
      expect(contentMockControls.snapshot().some(item => item.kind === 'weather_product' && item.status === 'draft'))
        .toBe(true)
    })
    const saved = contentMockControls.snapshot().find(item => item.kind === 'weather_product' && item.status === 'draft')
    expect(saved?.headline).toBe('Tornado Watch for Northern Kestrel County until 2 PM')
    const keys = Object.keys(saved?.payload ?? {}).sort()
    expect(keys).toEqual(WEATHER_PRODUCT_PAYLOAD_KEYS.filter(key => key !== 'supersedesPermalink').sort())
    expect(saved?.payload.delivery)
      .toEqual({ raiseAlert: true, post: { enabled: true, text: null } })
  })

  it('Publish is vetoed, with the plain messages, while a warning has no IBW', async () => {
    const outlet = await weatherOutlet()
    await renderEditorView({ item: null, kind: 'weather_product', outlets: [outlet] })
    await screen.findByTestId('zone-kestrel-county-north')
    set('product-type', 'warning')
    set('product-hazard', 'tornado')
    fireEvent.click(screen.getByTestId('zone-kestrel-county-north'))
    set('product-effective', '2026-12-02T09:00')
    set('product-expires', '2026-12-02T10:00')
    set('product-headline', 'Tornado Warning')
    click('action-publish')
    const errors = await screen.findByTestId('action-errors')
    expect(errors).toHaveTextContent('A warning needs What.')
    expect(screen.queryByTestId('publish-dialog')).toBeNull()
  })

  it('a ready product opens Publish with no generic alert / post block (the editor owns delivery)', async () => {
    const outlet = await weatherOutlet()
    await renderEditorView({ item: null, kind: 'weather_product', outlets: [outlet] })
    await screen.findByTestId('zone-kestrel-county-north')
    set('product-type', 'watch')
    set('product-hazard', 'tornado')
    fireEvent.click(screen.getByTestId('zone-kestrel-county-north'))
    set('product-effective', '2026-12-02T09:00')
    set('product-expires', '2026-12-02T10:00')
    set('product-headline', 'Tornado Watch')
    click('action-publish')
    expect(await screen.findByTestId('publish-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('publish-owns-delivery')).toBeInTheDocument()
  })

  it('a forecast opens Publish with the shell\'s own delivery block (it owns none)', async () => {
    const outlet = await weatherOutlet()
    await renderEditorView({ item: null, kind: 'forecast', outlets: [outlet] })
    await screen.findByRole('option', { name: 'Northern Kestrel County' })
    set('forecast-zone', 'kestrel-county-north')
    set('current-temp', '58')
    set('current-condition', 'Cloudy')
    set('current-condition-code', 'cloudy')
    set('current-wind-mph', '8')
    set('current-wind-dir', 'N')
    set('current-humidity', '50')
    set('current-observed', '2026-12-02T09:00')
    set('period-1-label', 'Today')
    set('period-1-temp', '60')
    set('period-1-precip', '10')
    set('period-1-condition', 'Cloudy')
    set('period-1-code', 'cloudy')
    set('period-1-wind', 'N 5 mph')
    set('period-1-detail', 'Cloudy all day.')
    click('action-publish')
    expect(await screen.findByTestId('publish-dialog')).toBeInTheDocument()
    expect(screen.queryByTestId('publish-owns-delivery')).toBeNull()
  })
})

describe('access', () => {
  it('a read-only role sees the product without a mutating control (the shell\'s and the editor\'s)', async () => {
    access.canControl = false
    const outlet = await weatherOutlet()
    const saved = await contentMock.create({
      ...blank('weather_product', outlet, { headline: 'Held' }),
      payload: { productType: 'watch', hazard: 'flood', action: 'new', zoneSlugs: [] },
    })
    await renderEditorView({ item: saved, kind: 'weather_product', outlets: [outlet], canControl: false })
    await screen.findByTestId('product-editor')
    expect(screen.queryByTestId('action-save')).toBeNull()
    expect(screen.queryByTestId('action-publish')).toBeNull()
    expect((screen.getByTestId('product-headline') as HTMLInputElement).readOnly).toBe(true)
    expect(screen.queryByRole('button', { name: /Upload imagery|Now/ })).toBeNull()
  })

  it.each([['weather_product'], ['forecast']] as const)(
    '"Add to inject queue" is the shell\'s own control and is offered for a saved %s (WX-012)',
    async kind => {
      registerContentInjectAttach(() => Promise.resolve())
      const outlet = await weatherOutlet()
      const saved = await contentMock.create({ ...blank(kind, outlet, { headline: 'Saved' }), payload: {} })
      await renderEditorView({ item: saved, kind, outlets: [outlet] })
      await screen.findByTestId(kind === 'forecast' ? 'forecast-editor' : 'product-editor')
      expect(screen.getByTestId('action-attach')).toHaveTextContent('Add to inject queue')
      // The editor supplies no such control of its own.
      expect(screen.getByTestId(kind === 'forecast' ? 'forecast-editor' : 'product-editor')
        .querySelector('[data-testid="action-attach"]')).toBeNull()
    },
  )
})

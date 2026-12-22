/**
 * Weather story 11: the product editor over the shell's props contract. Covers the product form
 * (type, hazard, zones, scenario-time window, IBW, actions, narrative), the delivery block, the
 * live participant preview (real story 07 components, no staff value in it), server validation
 * display, the read-only state, `draftEpoch`, supersedes links, and accessibility.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { renderRunSheet } from '@/features/controller/runSheet/runSheetTestHarness'
import { contentMock, resetContentMock } from '@/features/controller/content/contentMock'
import { zonedLocalToInstant } from '@/features/controller/content/zonedTime'
import { MOCK_SCENARIO_TIME_ZONE } from '@/core/clock'
import { pinScenarioClock, resetExerciseClock, seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { WEATHER_ZONE_FIXTURES } from '@/features/weather/contract'
import { ProductEditor } from './ProductEditor'
import { EditorHost, blank, heldDraft, heldPayload, weatherOutlet } from './staffTestKit'
import { readProductForm, writeProductPayload } from './model/productModel'

const TZ = MOCK_SCENARIO_TIME_ZONE

beforeEach(() => {
  resetContentMock()
  resetExerciseClock()
  pinScenarioClock('2026-12-02T14:00:00Z')
})

type HostOptions = Partial<Parameters<typeof EditorHost>[0]>

async function open(over: Parameters<typeof blank>[2] = {}, host: HostOptions = {}) {
  const outlet = await weatherOutlet()
  const result = renderRunSheet(
    <EditorHost
      Editor={ProductEditor}
      kind="weather_product"
      initial={blank('weather_product', outlet, over)}
      outlet={outlet}
      {...host}
    />,
  )
  await screen.findByTestId('product-editor')
  await screen.findByTestId(`zone-${WEATHER_ZONE_FIXTURES[0]?.slug}`)
  return result
}

const select = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } })
const type = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } })

async function fillWarning() {
  select('product-type', 'warning')
  select('product-hazard', 'tornado')
  fireEvent.click(screen.getByTestId('zone-kestrel-county-north'))
  type('product-effective', '2026-12-02T09:00')
  type('product-expires', '2026-12-02T10:15')
  type('product-headline', 'TORNADO WARNING for Kestrel County until 10:15 AM')
  for (const key of ['what', 'where', 'when', 'impacts']) type(`product-ibw-${key}`, `The ${key}`)
  type('product-actions', 'Take shelter now.\nStay away from windows.')
  type('product-narrative', 'A tornado was spotted.')
}

describe('the product form', () => {
  it('writes the staff payload from what the controller sets', async () => {
    await open()
    await fillWarning()
    const payload = heldPayload()
    expect(payload).toMatchObject({
      productType: 'warning',
      hazard: 'tornado',
      action: 'new',
      supersedesContentId: null,
      zoneSlugs: ['kestrel-county-north'],
      ibw: { what: 'The what', where: 'The where', when: 'The when', impacts: 'The impacts' },
      actions: ['Take shelter now.', 'Stay away from windows.'],
    })
    expect(payload.effectiveScenarioTime).toBe(zonedLocalToInstant('2026-12-02T09:00', TZ)?.toISOString())
    expect(payload.expiresScenarioTime).toBe(zonedLocalToInstant('2026-12-02T10:15', TZ)?.toISOString())
    expect(heldDraft().headline).toBe('TORNADO WARNING for Kestrel County until 10:15 AM')
    expect(heldDraft().bodyHtml).toBe('A tornado was spotted.')
  })

  it('stores the headline verbatim: no case change, no trimming of inner text, no cleaning', async () => {
    await open()
    type('product-headline', 'Tornado WARNING <b>until</b> 3:15  PM')
    expect(heldDraft().headline).toBe('Tornado WARNING <b>until</b> 3:15  PM')
    // `textContent` is not whitespace-normalised, so the double space must survive.
    expect(screen.getByTestId('product-headline-verbatim').textContent)
      .toContain('Tornado WARNING <b>until</b> 3:15  PM')
  })

  it('removes control characters from plain-text fields as they are typed', async () => {
    await open()
    type('product-narrative', `Line one\r\nLine${String.fromCharCode(7)} two`)
    expect(heldDraft().bodyHtml).toBe('Line one\nLine two')
  })

  it('lists the exercise zones (useZones) and allows several', async () => {
    await open()
    for (const zone of WEATHER_ZONE_FIXTURES) {
      fireEvent.click(screen.getByTestId(`zone-${zone.slug}`))
    }
    expect(heldPayload().zoneSlugs).toEqual(WEATHER_ZONE_FIXTURES.map(zone => zone.slug))
  })

  it('shows effective and expires as a scenario / wall pair in the exercise zone', async () => {
    await open()
    type('product-effective', '2026-12-02T09:00')
    const pair = screen.getByTestId('product-effective-pair')
    expect(pair).toHaveTextContent('Scenario')
    expect(pair).toHaveTextContent('Wall')
    expect(screen.getByLabelText(new RegExp(`Effective \\(scenario time, ${TZ}\\)`))).toBeInTheDocument()
  })

  it('"Now" sets the effective time to the scenario clock', async () => {
    await open()
    fireEvent.click(screen.getByTestId('product-effective-now'))
    expect(heldPayload().effectiveScenarioTime).toBe('2026-12-02T14:00:00.000Z')
  })

  it('shows a field problem beside the field once it is left, as icon + text', async () => {
    await open()
    type('product-effective', '2026-12-02T10:00')
    type('product-expires', '2026-12-02T09:00')
    fireEvent.blur(screen.getByTestId('product-expires'))
    const expires = screen.getByTestId('product-expires')
    expect(expires).toHaveAttribute('aria-invalid', 'true')
    const describedBy = expires.getAttribute('aria-describedby') ?? ''
    const helper = document.getElementById(describedBy)
    expect(helper).toHaveTextContent('It must expire after it takes effect.')
    expect(helper?.querySelector('svg')).not.toBeNull()
  })

  it('summarises what still stops Publish, and says ready when nothing does', async () => {
    await open()
    const summary = screen.getByTestId('product-readiness')
    expect(summary).toHaveTextContent(/to fix/)
    expect(summary).toHaveTextContent('Choose a product type.')
    await fillWarning()
    await waitFor(() => expect(screen.getByTestId('product-readiness')).toHaveTextContent('Ready to publish'))
  })

  it('requires the IBW on a warning and marks the fields required', async () => {
    await open()
    select('product-type', 'warning')
    expect(screen.getByTestId('product-readiness')).toHaveTextContent('A warning needs What.')
    expect(screen.getByRole('textbox', { name: /^What/ })).toBeRequired()
    select('product-type', 'watch')
    expect(screen.getByTestId('product-readiness')).not.toHaveTextContent('A warning needs What.')
  })

  it('an update asks for the product it replaces, from the published weather products', async () => {
    const outlet = await weatherOutlet()
    const watch = await contentMock.create({
      ...blank('weather_product', outlet, { headline: 'Tornado Watch for Kestrel County' }),
      payload: writeProductPayload(readProductForm({
        productType: 'watch', hazard: 'tornado', action: 'new', zoneSlugs: ['kestrel-county-north'],
        effectiveScenarioTime: '2026-12-02T13:00:00.000Z', expiresScenarioTime: '2026-12-02T19:00:00.000Z',
        ibw: null, actions: [],
      }, TZ), TZ),
    })
    await contentMock.publish(watch.id, null)
    await open()
    expect(screen.queryByTestId('product-supersedes')).not.toBeInTheDocument()
    select('product-action', 'update')
    const replaces = await screen.findByTestId('product-supersedes')
    await waitFor(() => expect(within(replaces).getByRole('option', { name: /Tornado Watch for Kestrel County/ })).toBeInTheDocument())
    expect(screen.getByTestId('product-readiness')).toHaveTextContent('Name the product this update replaces.')
    select('product-supersedes', watch.id)
    expect(heldPayload()).toMatchObject({ action: 'update', supersedesContentId: watch.id })
    select('product-action', 'new')
    expect(heldPayload().supersedesContentId).toBeNull()
  })
})

describe('inside an outer router (the real console)', () => {
  it('mounts the product editor and its preview without a nested-router error', async () => {
    const outlet = await weatherOutlet()
    renderRunSheet(
      <MemoryRouter>
        <EditorHost Editor={ProductEditor} kind="weather_product" initial={blank('weather_product', outlet)} outlet={outlet} />
      </MemoryRouter>,
    )
    await screen.findByTestId('product-editor')
    await screen.findByTestId('zone-kestrel-county-north')
    await fillWarning()
    expect(screen.getByTestId('product-preview-body')).toBeInTheDocument()
  })
})

describe('counters use the same measure as the checks (review L-2, item 8)', () => {
  const emoji = '\u{1F32A}'
  it('the IBW counter counts UTF-16 units, so 3 emoji read 6', async () => {
    await open()
    select('product-type', 'warning')
    type('product-ibw-what', emoji.repeat(3))
    expect(screen.getByTestId('product-ibw-what').closest('div')?.parentElement?.textContent)
      .toContain('6 of 1000')
  })

  it('the post counter measures stripped text, so tags do not count', async () => {
    await open()
    await fillWarning()
    type('delivery-post-text', '<b>Hi</b>')
    expect(screen.getByTestId('delivery-post').textContent).toContain('2 of 280')
  })
})

describe('the readiness summary (L-6)', () => {
  it('announces only the count; the list is visible but not live', async () => {
    await open()
    const count = screen.getByTestId('product-readiness-count')
    expect(count).toHaveAttribute('role', 'status')
    expect(count).toHaveTextContent(/things to fix before publishing/)
    expect(count).not.toHaveTextContent('Choose')
    const list = screen.getByTestId('product-readiness-list')
    expect(list.closest('[role="status"]')).toBeNull()
    expect(list.textContent?.length).toBeGreaterThan(0)
  })
})

describe('delivery options (D4-010, D4-011)', () => {
  it('a warning: the alert is locked on and shows the mapped severity as read-only text', async () => {
    await open()
    select('product-type', 'warning')
    const alert = screen.getByTestId('delivery-raise-alert') as HTMLInputElement
    expect(alert.checked).toBe(true)
    expect(alert.disabled).toBe(true)
    expect(screen.getByTestId('delivery-alert')).toHaveTextContent('locked on for a warning')
    expect(screen.getByTestId('delivery-alert-band')).toHaveTextContent(
      'Warning — emergency band on every channel',
    )
    expect((heldPayload().delivery as { raiseAlert: boolean }).raiseAlert).toBe(true)
  })

  it('a watch and an advisory: the alert can be switched off, with its own mapped text', async () => {
    await open()
    select('product-type', 'watch')
    expect(screen.getByTestId('delivery-alert-band')).toHaveTextContent('Watch — advisory ticker')
    fireEvent.click(screen.getByTestId('delivery-raise-alert'))
    expect((heldPayload().delivery as { raiseAlert: boolean }).raiseAlert).toBe(false)
    select('product-type', 'advisory')
    expect(screen.getByTestId('delivery-alert-band')).toHaveTextContent('Advisory')
  })

  it('a cancel clears the earlier alert and raises none', async () => {
    await open()
    select('product-type', 'warning')
    select('product-action', 'cancel')
    expect(screen.getByTestId('delivery-alert-cancel')).toHaveTextContent('raises none')
    expect(screen.queryByTestId('delivery-raise-alert')).not.toBeInTheDocument()
    expect((heldPayload().delivery as { raiseAlert: boolean }).raiseAlert).toBe(false)
  })

  it('the post defaults on for a watch or warning and off for an advisory (Q2), until the controller chooses', async () => {
    await open()
    select('product-type', 'watch')
    expect((screen.getByTestId('delivery-post-enabled') as HTMLInputElement).checked).toBe(true)
    select('product-type', 'advisory')
    expect((screen.getByTestId('delivery-post-enabled') as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByTestId('delivery-post-enabled'))
    select('product-type', 'warning')
    // The controller chose "post" on an advisory; the default no longer overrides that choice.
    expect((screen.getByTestId('delivery-post-enabled') as HTMLInputElement).checked).toBe(true)
  })

  it('the post text defaults to the headline verbatim, is editable, capped at 280, and resettable', async () => {
    await open()
    select('product-type', 'warning')
    type('product-headline', 'Tornado WARNING for Kestrel County')
    const text = screen.getByTestId('delivery-post-text') as HTMLTextAreaElement
    expect(text.value).toBe('Tornado WARNING for Kestrel County')
    expect((heldPayload().delivery as { post: { text: unknown } }).post.text).toBeNull()
    expect(screen.getByTestId('delivery-link-card-text')).toHaveTextContent('Tornado WARNING for Kestrel County')
    expect(screen.getByTestId('delivery-link-card')).toHaveTextContent('@WeatherDesk')

    type('delivery-post-text', 'Take shelter now: tornado warning for Kestrel County.')
    expect((heldPayload().delivery as { post: { text: unknown } }).post.text)
      .toBe('Take shelter now: tornado warning for Kestrel County.')

    type('delivery-post-text', 'p'.repeat(281))
    expect(screen.getByTestId('product-readiness')).toHaveTextContent('The post is over 280 characters.')

    fireEvent.click(screen.getByTestId('delivery-post-reset'))
    expect((heldPayload().delivery as { post: { text: unknown } }).post.text).toBeNull()
  })

  it('persists the options into the payload delivery block (scheduled issuance honours them, FC-7a)', async () => {
    await open()
    select('product-type', 'watch')
    fireEvent.click(screen.getByTestId('delivery-post-enabled'))
    expect(heldPayload().delivery)
      .toEqual({ raiseAlert: true, post: { enabled: false, text: null } })
  })
})

describe('the live participant preview (COR-041)', () => {
  it('renders the real SeverityChip, IbwGrid and ProductText with the NWS furniture, from the draft', async () => {
    await open()
    await fillWarning()
    const body = screen.getByTestId('product-preview-body')
    expect(within(body).getByTestId('weather-severity-chip')).toHaveTextContent('WARNING')
    expect(within(body).getByTestId('weather-ibw-grid')).toHaveTextContent('The what')
    const text = within(body).getByTestId('weather-product-text')
    expect(text.textContent).toContain('...TORNADO WARNING for Kestrel County until 10:15 AM...')
    expect(text.textContent).toContain('&&')
    expect(text.textContent).toContain('$$')
    expect(text.textContent).toContain('Take shelter now.')
    expect(within(body).getByTestId('weather-product-times')).toBeInTheDocument()
  })

  it('updates as the controller types, and shows the headline exactly as typed', async () => {
    await open()
    select('product-type', 'watch')
    select('product-hazard', 'flood')
    type('product-headline', 'FLOOD Watch Until Noon')
    expect(screen.getByTestId('weather-preview-headline').textContent).toBe('FLOOD Watch Until Noon')
    type('product-headline', 'FLOOD Watch Until 6 PM')
    expect(screen.getByTestId('weather-preview-headline').textContent).toBe('FLOOD Watch Until 6 PM')
    expect(screen.getByTestId('weather-severity-chip')).toHaveTextContent('WATCH')
  })

  it('never puts the superseded product\'s content id in the preview (an update of a published product)', async () => {
    const outlet = await weatherOutlet()
    const watch = await contentMock.create({
      ...blank('weather_product', outlet, { headline: 'Tornado Watch for Kestrel County' }),
      payload: writeProductPayload(readProductForm({
        productType: 'watch', hazard: 'tornado', action: 'new', zoneSlugs: ['kestrel-county-north'],
        effectiveScenarioTime: '2026-12-02T13:00:00.000Z', expiresScenarioTime: '2026-12-02T19:00:00.000Z',
        ibw: null, actions: [],
      }, TZ), TZ),
    })
    await contentMock.publish(watch.id, null)
    await open()
    await fillWarning()
    select('product-action', 'update')
    const replaces = await screen.findByTestId('product-supersedes')
    await waitFor(() => expect(within(replaces).getByRole('option', { name: /Tornado Watch for Kestrel County/ })).toBeInTheDocument())
    select('product-supersedes', watch.id)
    expect(heldPayload().supersedesContentId).toBe(watch.id)
    expect(screen.getByTestId('product-preview-body').innerHTML).not.toContain(watch.id)
  })

  it('asks for a type and a hazard first', async () => {
    await open()
    expect(screen.getByTestId('weather-preview-incomplete')).toBeInTheDocument()
  })

  it('never shows a staff-only value: the delivery text and content ids stay out of the preview', async () => {
    await open()
    await fillWarning()
    type('delivery-post-text', 'STAFF-ONLY-POST-TEXT')
    const body = screen.getByTestId('product-preview-body')
    expect(body.textContent).not.toContain('STAFF-ONLY-POST-TEXT')
    expect(body.textContent).not.toContain('raiseAlert')
    expect(body.textContent).not.toContain('@WeatherDesk')
  })

  it('keeps the two worlds apart: the preview sits in the staff frame, outside any staff control', async () => {
    await open()
    const frame = screen.getByTestId('product-preview')
    expect(frame).toHaveAttribute('aria-label', 'Preview as participant (read-only)')
    expect(frame.closest('[data-testid="product-editor"]')).not.toBeNull()
    // The skin scope (participant) is INSIDE the frame; the form controls are outside it.
    expect(within(frame).queryByTestId('product-headline')).not.toBeInTheDocument()
    expect(within(frame).getByTestId('weather-preview-product')).toBeInTheDocument()
  })

  it('cancels link clicks inside the preview so the staff page never moves', async () => {
    await open()
    const body = screen.getByTestId('product-preview-body')
    const link = document.createElement('a')
    link.href = '/weather/elsewhere'
    body.appendChild(link)
    const notPrevented = fireEvent.click(link)
    expect(notPrevented).toBe(false)
  })

  it('can be hidden and shown, from the button and from Alt+Shift+P', async () => {
    await open()
    fireEvent.click(screen.getByTestId('product-preview-toggle'))
    expect(screen.queryByTestId('product-preview')).not.toBeInTheDocument()
    fireEvent.keyDown(screen.getByTestId('product-editor'), { code: 'KeyP', key: 'P', altKey: true, shiftKey: true })
    expect(screen.getByTestId('product-preview')).toBeInTheDocument()
    expect(screen.getByTestId('product-shortcut-hints')).toHaveTextContent('Alt+Shift+P')
  })
})

describe('server validation, read-only and the draft epoch', () => {
  it('shows the server\'s refusal as a flat list at the top (role alert, icon + text)', async () => {
    await open({}, { validation: ['The hazard is not recognised.', 'The zone does not exist.'] })
    const box = screen.getByTestId('product-validation')
    expect(box).toHaveAttribute('role', 'alert')
    expect(box).toHaveTextContent('The server did not accept this product')
    expect(box).toHaveTextContent('The hazard is not recognised.')
    expect(box).toHaveTextContent('The zone does not exist.')
  })

  it('read-only: every field is read-only or disabled and no mutating control exists', async () => {
    await open({ headline: 'Held headline' }, { readOnly: true })
    expect((screen.getByTestId('product-headline') as HTMLInputElement).readOnly).toBe(true)
    expect((screen.getByTestId('product-type') as HTMLSelectElement).disabled).toBe(true)
    expect((screen.getByTestId('zone-kestrel-county-north') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByTestId('delivery-post-enabled') as HTMLInputElement).disabled).toBe(true)
    for (const absent of ['product-effective-now', 'product-expires-now']) {
      expect(screen.queryByTestId(absent)).not.toBeInTheDocument()
    }
    expect(screen.queryByRole('button', { name: /Upload imagery|From library|Remove/ })).not.toBeInTheDocument()
    type('product-headline', 'Typed anyway')
    expect(heldDraft().headline).toBe('Held headline')
  })

  it('re-reads the form when the shell replaces the draft wholesale (draftEpoch)', async () => {
    const outlet = await weatherOutlet()
    const replacement = {
      ...blank('weather_product', outlet, { headline: 'Replaced' }),
      payload: { productType: 'advisory', hazard: 'dense_fog', action: 'new', zoneSlugs: [] },
    }
    await open({}, { replacement })
    select('product-type', 'warning')
    fireEvent.click(screen.getByTestId('host-replace'))
    expect((screen.getByTestId('product-type') as HTMLSelectElement).value).toBe('advisory')
    expect((screen.getByTestId('product-hazard') as HTMLSelectElement).value).toBe('dense_fog')
  })

  it('shows a published product\'s revise help', async () => {
    await open({}, { mode: 'revise' })
    expect(screen.getByTestId('product-revision-help')).toHaveTextContent('This product is published.')
  })
})

describe('supersession is fixed once published (weather story 04)', () => {
  const HINT = 'Issue a new product to change this.'

  async function publishedUpdate() {
    const outlet = await weatherOutlet()
    const payload = writeProductPayload(readProductForm({
      productType: 'warning', hazard: 'tornado', action: 'update', supersedesContentId: 'b2b2b2b2-0000-4000-8000-000000000001',
      zoneSlugs: ['kestrel-county-north'],
      effectiveScenarioTime: '2026-12-02T13:00:00.000Z', expiresScenarioTime: '2026-12-02T15:15:00.000Z',
      ibw: { what: 'A', where: 'B', when: 'C', impacts: 'D' }, actions: ['Take shelter.'],
    }, TZ), TZ)
    const created = await contentMock.create({ ...blank('weather_product', outlet, { headline: 'Tornado Warning extended' }), payload })
    const item = (await contentMock.publish(created.id, null)).item
    return { outlet, payload, item }
  }

  async function show(status: 'published' | 'retracted' | 'draft' | 'scheduled', mode: 'edit' | 'revise' = 'edit') {
    const { outlet, payload, item } = await publishedUpdate()
    const never = status === 'draft' || status === 'scheduled'
    const publishedScenarioTime = never ? null : item.publishedScenarioTime
    const shown = { ...item, status, publishedScenarioTime }
    renderRunSheet(
      <EditorHost
        Editor={ProductEditor}
        kind="weather_product"
        initial={{ ...blank('weather_product', outlet, { headline: item.headline }), payload }}
        outlet={outlet}
        item={shown}
        mode={mode}
      />,
    )
    await screen.findByTestId('product-editor')
  }

  it.each([
    ['published', 'revise'],
    ['retracted', 'edit'],
  ] as const)('shows Action and "replaces" read-only on a %s product, focusable, with the hint', async (status, mode) => {
    await show(status, mode)
    for (const testId of ['product-action', 'product-supersedes']) {
      const field = screen.getByTestId(testId) as HTMLInputElement
      expect(field.tagName).toBe('INPUT')
      expect(field.readOnly).toBe(true)
      expect(field.disabled).toBe(false)
      expect(field.tabIndex).not.toBe(-1)
      field.focus()
      expect(document.activeElement).toBe(field)
      const hint = document.getElementById(field.getAttribute('aria-describedby') ?? '')
      expect(hint).toHaveTextContent(HINT)
    }
    expect((screen.getByTestId('product-action') as HTMLInputElement).value).toBe('Update (replaces a product)')
    type('product-action', 'New')
    expect(heldPayload()).toMatchObject({ action: 'update', supersedesContentId: 'b2b2b2b2-0000-4000-8000-000000000001' })
  })

  it.each(['draft', 'scheduled'] as const)('leaves both editable on a %s product', async status => {
    await show(status)
    expect(screen.getByTestId('product-action').tagName).toBe('SELECT')
    expect((screen.getByTestId('product-action') as HTMLSelectElement).disabled).toBe(false)
    expect((screen.getByTestId('product-supersedes') as HTMLSelectElement).disabled).toBe(false)
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()
    select('product-action', 'new')
    expect(heldPayload()).toMatchObject({ action: 'new' })
  })
})

describe('accessibility (NFR-001)', () => {
  it('has no serious or critical axe violation, filled in', async () => {
    const { container } = await open()
    await fillWarning()
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('names every control, with the severity as text in the preview and the alert band as text', async () => {
    await open()
    select('product-type', 'warning')
    select('product-hazard', 'tornado')
    for (const name of [/^Product type/, /^Hazard/, /^Action/]) {
      expect(screen.getByRole('combobox', { name })).toBeInTheDocument()
    }
    for (const name of [/^Headline/, /^Narrative/, /^Preparedness actions/, /^Post text/]) {
      expect(screen.getByRole('textbox', { name })).toBeInTheDocument()
    }
    expect(screen.getByTestId('weather-severity-chip').textContent).toMatch(/WARNING/)
    expect(screen.getByTestId('delivery-alert-band').textContent).toMatch(/Warning/)
  })
})

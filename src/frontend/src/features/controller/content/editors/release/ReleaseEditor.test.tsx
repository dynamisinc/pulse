/**
 * The release editor INSIDE the real authoring shell over the in-memory content server (press-room
 * story 13): registration, the org picker (every org persona), the outlet following the org,
 * saving the PC-1 fields, the PDF attachment, readiness, read-only gating, an unregistered kind and
 * axe. Imports `./registerReleaseEditor` directly; `editors.ts` is the orchestrator's seam.
 */
import './registerReleaseEditor'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { SEEDED_PERSONAS } from '@/features/personas'
import { contentMock, contentMockControls, resetContentMock } from '../../contentMock'
import { renderEditorView } from '../../contentTestKit'
import { getContentKindEditor, resetContentKindEditorsForTests } from '../../kindEditors'
import { installProseMirrorPolyfills } from '../../article/articleTestSetup'
import { AUTOSAVE_DELAY_MS } from '../../useDraftEditor'
import { ReleaseEditor } from './ReleaseEditor'
import { releaseFormLoader } from './releaseFormLoader'
import { releaseReadiness } from './releaseModel'

installProseMirrorPolyfills()

// Independent of the demo switch (#936): these tests need the Press channel offered.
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

const ORGS = SEEDED_PERSONAS.filter(persona => persona.kind === 'org' && persona.archived !== true)

beforeEach(() => {
  access.canControl = true
  resetContentMock()
})

async function open() {
  const outlets = await contentMock.outlets()
  const view = await renderEditorView({ item: null, kind: 'release', outlets })
  await screen.findByTestId('release-editor')
  // The personas resolve asynchronously.
  await waitFor(() => expect(within(org()).getAllByRole('option').length).toBeGreaterThan(1))
  return view
}

const org = () => screen.getByTestId('release-org') as HTMLSelectElement

describe('registration', () => {
  it('registers ReleaseEditor for release, owning its outlet, with readiness', () => {
    const registered = getContentKindEditor('release')
    expect(registered?.component).toBe(ReleaseEditor)
    expect(registered?.ownsOutlet).toBe(true)
    expect(registered?.isReadyToPublish).toBe(releaseReadiness)
    expect(registered?.ownsDeliveryOptions).toBe(false)
  })
})

describe('org picker', () => {
  it('lists every org persona in the exercise, and no human persona', async () => {
    await open()
    const options = within(org()).getAllByRole('option').slice(1)
    expect(ORGS.length).toBeGreaterThan(1)
    expect(options).toHaveLength(ORGS.length)
    for (const persona of ORGS) {
      expect(options.some(option => option.textContent?.includes(persona.displayName))).toBe(true)
    }
  })

  it('files the release under the org\'s newsroom and saves the PC-1 fields', async () => {
    await open()
    const chosen = ORGS[0]
    if (!chosen) throw new Error('no org persona')
    fireEvent.change(org(), { target: { value: chosen.id } })
    // The shell no longer offers its own outlet select: the outlet follows the org.
    expect(screen.queryByTestId('shell-outlet')).toBeNull()
    expect(screen.getByTestId('release-org-note').textContent).toContain(`${chosen.displayName} Newsroom`)

    fireEvent.change(screen.getByRole('textbox', { name: /Headline/ }), { target: { value: 'Outage update' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Dateline' }), { target: { value: 'FAIRHAVEN, Ga. —' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Contact name' }), { target: { value: 'Pat Lee' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Contact phone' }), { target: { value: '555-0100' } })

    await waitFor(async () => {
      const saved = (await contentMock.list({ channel: '', outletId: '', status: '', kind: 'release' }))
        .find(item => item.headline === 'Outage update')
      expect(saved).toBeTruthy()
      expect(saved?.outlet.name).toBe(`${chosen.displayName} Newsroom`)
      expect(saved?.payload).toMatchObject({
        orgPersonaId: chosen.id,
        dateline: 'FAIRHAVEN, Ga. —',
        contact: { name: 'Pat Lee', phone: '555-0100' },
        inputPath: 'rich',
      })
    }, { timeout: AUTOSAVE_DELAY_MS + 3000 })
  }, 10_000)

  it('strips what the server would refuse as the controller types', async () => {
    await open()
    fireEvent.change(screen.getByRole('textbox', { name: 'Dateline' }), { target: { value: 'A<b>B' } })
    expect((screen.getByRole('textbox', { name: 'Dateline' }) as HTMLInputElement).value).toBe('AbB')
  })

  it('warns, with text and an icon, when contact details have no name', async () => {
    await open()
    fireEvent.change(screen.getByRole('textbox', { name: 'Contact phone' }), { target: { value: '555' } })
    expect(screen.getByText(/a contact is not saved without one/)).toBeTruthy()
  })
})

describe('PDF attachment', () => {
  it('uploads a PDF and shows its name, size and a download link, with no inline preview', async () => {
    await open()
    const file = new File([new Uint8Array(2048)], 'statement.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByTestId('release-pdf-input'), { target: { files: [file] } })
    expect((await screen.findByTestId('release-pdf-name')).textContent).toBe('statement.pdf')
    expect(screen.getByTestId('release-pdf-size').textContent).toBe('2.0 KB')
    const link = await screen.findByTestId('release-pdf-download')
    expect(link.getAttribute('href')).toBeTruthy()
    expect(screen.getByTestId('release-pdf').querySelector('iframe, embed, object')).toBeNull()
    fireEvent.click(screen.getByTestId('release-pdf-remove'))
    expect(screen.queryByTestId('release-pdf-name')).toBeNull()
  })

  it('refuses a non-PDF with a message', async () => {
    await open()
    const file = new File(['x'], 'notes.txt', { type: 'text/plain' })
    fireEvent.change(screen.getByTestId('release-pdf-input'), { target: { files: [file] } })
    expect((await screen.findByTestId('release-pdf-error')).textContent).toMatch(/Attach a PDF/)
  })
})

describe('read-only and loading', () => {
  it('shows no mutating control to a read-only role or on a retracted release', async () => {
    const seeded = contentMockControls.snapshot().find(item => item.kind === 'release')
    if (!seeded) throw new Error('no seeded release')
    for (const canControl of [false, true]) {
      access.canControl = canControl
      const { unmount } = await renderEditorView({
        item: seeded, outlets: await contentMock.outlets(), canControl,
      })
      await screen.findByTestId('release-editor')
      // Retracted in the fixtures, so read-only for everyone; a viewer never has a control.
      expect(screen.queryByTestId('release-pdf-attach')).toBeNull()
      expect(screen.queryByTestId('release-pdf-remove')).toBeNull()
      expect(screen.queryByRole('toolbar')).toBeNull()
      expect((screen.getByTestId('release-org') as HTMLSelectElement).disabled).toBe(true)
      unmount()
    }
  })

  it('offers Retry when the form chunk cannot load, then loads it', async () => {
    const real = releaseFormLoader.load
    const spy = vi.spyOn(releaseFormLoader, 'load').mockRejectedValueOnce(new Error('offline'))
    await renderEditorView({ item: null, kind: 'release', outlets: await contentMock.outlets() })
    fireEvent.click(await screen.findByTestId('release-editor-retry'))
    spy.mockImplementation(real)
    expect(await screen.findByTestId('release-editor')).toBeTruthy()
  })

  it('is axe clean', async () => {
    const { container } = await open()
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})

// LAST: it empties the registry (the registration under test is the module's import above).
describe('unregistered kind', () => {
  it('still shows the shell\'s "No editor for this kind" row', async () => {
    resetContentKindEditorsForTests()
    await renderEditorView({ item: null, kind: 'release', outlets: await contentMock.outlets() })
    expect(screen.getByTestId('no-editor-row').textContent).toMatch(/No editor for this kind/)
  })
})

afterEach(() => { vi.restoreAllMocks() })

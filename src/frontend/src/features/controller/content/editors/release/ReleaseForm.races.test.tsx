/**
 * Edits made while the release form awaits something (press-room story 13, cold review W-1..W-4):
 * a PDF upload and a newsroom create must not overwrite what the controller typed meanwhile, the
 * org box waits for outlets, and readiness refuses while the outlets are unknown, through the
 * shell's own Publish gate.
 */
import './registerReleaseEditor'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { SEEDED_PERSONAS } from '@/features/personas'
import { contentMock, mockCreateOutlet, resetContentMock } from '../../contentMock'
import { renderEditorView } from '../../contentTestKit'
import { blankDraft } from '../../draftModel'
import { installProseMirrorPolyfills } from '../../article/articleTestSetup'
import { AUTOSAVE_DELAY_MS } from '../../useDraftEditor'
import { releaseReadiness } from './releaseModel'
import { isReleaseBusy, newsroomFor, setKnownOutlets, setReleaseBusy } from './releaseOutlets'
import type { StaffOutletDto } from '../../types'

installProseMirrorPolyfills()

// Independent of the demo switch (#936): these tests need the Press channel offered.
vi.mock('@/core/config/offeredFeatures', async () =>
  (await import('@/test/offeredFeatures')).offeredFeaturesMock())

vi.mock('@/features/controller/access/useCanControl', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCanControl: () => true,
  useCanWriteChannelContent: () => true,
  useCanEditContent: () => true,
  useCanStaffPost: () => true,
  useCanStaffPin: () => true,
}))

interface Deferred<T> { promise: Promise<T>, resolve: (value: T) => void }
function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

type Step = null | (() => Promise<unknown>)
const gate = vi.hoisted(() => ({ upload: null as Step, create: null as Step }))
vi.mock('./releaseDocument', async importOriginal => ({
  ...(await importOriginal<typeof import('./releaseDocument')>()),
  uploadReleaseDocument: () => gate.upload?.(),
}))
vi.mock('./releaseNewsroom', () => ({ createNewsroom: () => gate.create?.() }))

const ORGS = SEEDED_PERSONAS.filter(persona => persona.kind === 'org' && persona.archived !== true)

beforeEach(() => {
  resetContentMock()
  setKnownOutlets(null)
  gate.upload = null
  gate.create = null
})

async function setup() {
  const outlets = await contentMock.outlets()
  const a = ORGS.find(org => newsroomFor(outlets, org.id) !== undefined)
  const b = ORGS.find(org => org !== a && newsroomFor(outlets, org.id) !== undefined)
  const bare = ORGS.find(org => newsroomFor(outlets, org.id) === undefined)
  if (!a || !b || !bare) throw new Error('fixtures')
  const item = await contentMock.create({
    ...blankDraft('release', newsroomFor(outlets, a.id)?.id ?? ''),
    headline: 'Boil notice',
    payload: { orgPersonaId: a.id },
  })
  return { outlets, a, b, bare, item }
}

const orgSelect = () => screen.getByTestId('release-org') as HTMLSelectElement
const savedPayload = async (id: string) =>
  (await contentMock.list({ channel: '', outletId: '', status: '', kind: 'release' }))
    .find(row => row.id === id)?.payload

describe('edits during an await', () => {
  it('keeps a contact edit made during a PDF upload (W-1) and announces the upload (S-4)', async () => {
    const { outlets, item } = await setup()
    const upload = deferred<unknown>()
    gate.upload = () => upload.promise
    await renderEditorView({ item, outlets })
    await screen.findByTestId('release-editor')
    fireEvent.change(screen.getByTestId('release-pdf-input'), {
      target: { files: [new File(['%PDF'], 'plan.pdf', { type: 'application/pdf' })] },
    })
    await waitFor(() => expect(screen.getByTestId('release-pdf-status').textContent).toMatch(/Uploading/))
    fireEvent.change(screen.getByRole('textbox', { name: 'Contact name' }), { target: { value: 'Pat Lee' } })
    await act(async () => { upload.resolve({ mediaId: 'm1', fileName: 'plan.pdf', sizeBytes: 4, url: '' }) })
    await waitFor(async () => {
      expect(await savedPayload(item.id)).toMatchObject({
        contact: { name: 'Pat Lee' }, document: { mediaId: 'm1' },
      })
    }, { timeout: AUTOSAVE_DELAY_MS + 3000 })
    expect(screen.getByTestId('release-pdf-status').textContent).toBe('')
  }, 10_000)

  it('keeps a dateline edit made during a newsroom create (W-2)', async () => {
    const { outlets, bare, item } = await setup()
    const create = deferred<unknown>()
    gate.create = () => create.promise
    await renderEditorView({ item, outlets })
    await screen.findByTestId('release-editor')
    await waitFor(() => expect(within(orgSelect()).getAllByRole('option').length).toBeGreaterThan(1))
    fireEvent.change(screen.getByTestId('release-newsroom-org'), { target: { value: bare.id } })
    fireEvent.click(screen.getByTestId('release-newsroom-button'))
    fireEvent.change(screen.getByRole('textbox', { name: 'Dateline' }), { target: { value: 'FAIRHAVEN —' } })
    const room = mockCreateOutlet({
      slug: 'bare-room', name: bare.displayName,
      parentOutletId: outlets.find(o => o.channelId === 'press' && o.parentOutletId === null)?.id ?? null,
      pairedPersonaId: bare.id, skinKey: 'wire-room',
    })
    await act(async () => { create.resolve(room) })
    await waitFor(async () => {
      expect(await savedPayload(item.id)).toMatchObject({ orgPersonaId: bare.id, dateline: 'FAIRHAVEN —' })
    }, { timeout: AUTOSAVE_DELAY_MS + 3000 })
  }, 10_000)
})

describe('a form that is gone before the await ends (W-1)', () => {
  it('writes nothing from a newsroom create that finishes after unmount', async () => {
    const { outlets, a, bare, item } = await setup()
    const create = deferred<unknown>()
    gate.create = () => create.promise
    const { unmount } = await renderEditorView({ item, outlets })
    await screen.findByTestId('release-editor')
    await waitFor(() => expect(within(orgSelect()).getAllByRole('option').length).toBeGreaterThan(1))
    fireEvent.change(screen.getByTestId('release-newsroom-org'), { target: { value: bare.id } })
    fireEvent.click(screen.getByTestId('release-newsroom-button'))
    unmount()
    const room = mockCreateOutlet({
      slug: 'late-room', name: bare.displayName,
      parentOutletId: outlets.find(o => o.channelId === 'press' && o.parentOutletId === null)?.id ?? null,
      pairedPersonaId: bare.id, skinKey: 'wire-room',
    })
    await act(async () => { create.resolve(room) })
    await new Promise(done => setTimeout(done, AUTOSAVE_DELAY_MS + 500))
    expect(await savedPayload(item.id)).toMatchObject({ orgPersonaId: a.id })
  }, 10_000)

  it('writes nothing from a PDF upload that finishes after unmount', async () => {
    const { outlets, item } = await setup()
    const upload = deferred<unknown>()
    gate.upload = () => upload.promise
    const { unmount } = await renderEditorView({ item, outlets })
    await screen.findByTestId('release-editor')
    fireEvent.change(screen.getByTestId('release-pdf-input'), {
      target: { files: [new File(['%PDF'], 'plan.pdf', { type: 'application/pdf' })] },
    })
    unmount()
    await act(async () => { upload.resolve({ mediaId: 'm9', fileName: 'plan.pdf', sizeBytes: 4, url: '' }) })
    await new Promise(done => setTimeout(done, AUTOSAVE_DELAY_MS + 500))
    expect((await savedPayload(item.id))?.document ?? null).toBeNull()
  }, 10_000)
})

describe('Publish while something is in flight (S-5)', () => {
  it('refuses Publish during a PDF upload, then allows it once it ends', async () => {
    const { outlets, item } = await setup()
    const upload = deferred<unknown>()
    gate.upload = () => upload.promise
    await renderEditorView({ item, outlets })
    await screen.findByTestId('release-editor')
    await waitFor(() => expect(orgSelect().disabled).toBe(false))
    fireEvent.change(screen.getByTestId('release-pdf-input'), {
      target: { files: [new File(['%PDF'], 'plan.pdf', { type: 'application/pdf' })] },
    })
    await waitFor(() => expect(screen.getByTestId('release-pdf-status').textContent).toMatch(/Uploading/))
    fireEvent.click(screen.getByTestId('action-publish'))
    expect((await screen.findByTestId('action-errors')).textContent).toMatch(/still running/)
    expect(screen.queryByTestId('publish-dialog')).toBeNull()
    await act(async () => { upload.resolve({ mediaId: 'm3', fileName: 'p.pdf', sizeBytes: 4, url: '' }) })
    await waitFor(() => expect(screen.getByTestId('release-pdf-status').textContent).toBe(''))
    fireEvent.click(screen.getByTestId('action-publish'))
    expect(await screen.findByTestId('publish-dialog')).toBeTruthy()
  }, 10_000)
})

describe('the busy mark is per form instance', () => {
  it('is not cleared by another instance unmounting', () => {
    const first = Symbol('a')
    const second = Symbol('b')
    setReleaseBusy(second, true)
    setReleaseBusy(first, false)
    expect(isReleaseBusy()).toBe(true)
    setReleaseBusy(second, false)
    expect(isReleaseBusy()).toBe(false)
  })
})

describe('a finished await while the form is locked (W-4)', () => {
  // A conflict freezes the form the real way: someone else saves the item, then the controller's
  // autosave is refused (409) and the shell holds the draft until it is resolved.
  async function lockByConflict(item: Awaited<ReturnType<typeof setup>>['item']) {
    await contentMock.update(item.id, {
      ...blankDraft('release', item.outlet.id),
      headline: 'Edited elsewhere',
      payload: item.payload,
      version: item.version,
    })
    fireEvent.change(screen.getByRole('textbox', { name: /Headline/ }), { target: { value: 'Mine' } })
    // Wait for the conflict itself, not only a disabled select (which also means "outlets not
    // loaded"), then flush React's passive effects: the form's `editableRef` is updated in a
    // useEffect, and an await that resolves before it runs still sees an editable form. Under a
    // loaded CI runner that gap made the locked-form tests flaky.
    await waitFor(
      () => {
        expect(screen.getByTestId('conflict-banner')).toBeTruthy()
        expect(orgSelect().disabled).toBe(true)
      },
      { timeout: AUTOSAVE_DELAY_MS + 3000 },
    )
    await act(async () => {})
  }

  it('says so when a PDF upload ends after the form was locked', async () => {
    const { outlets, item } = await setup()
    const upload = deferred<unknown>()
    gate.upload = () => upload.promise
    await renderEditorView({ item, outlets })
    await screen.findByTestId('release-editor')
    await waitFor(() => expect(orgSelect().disabled).toBe(false))
    fireEvent.change(screen.getByTestId('release-pdf-input'), {
      target: { files: [new File(['%PDF'], 'plan.pdf', { type: 'application/pdf' })] },
    })
    await lockByConflict(item)
    await act(async () => { upload.resolve({ mediaId: 'm2', fileName: 'p.pdf', sizeBytes: 4, url: '' }) })
    expect((await screen.findByTestId('release-pdf-error')).textContent).toMatch(/locked/)
  }, 15_000)

  it('says the newsroom was created when the form was locked before it finished', async () => {
    const { outlets, bare, item } = await setup()
    const create = deferred<unknown>()
    gate.create = () => create.promise
    await renderEditorView({ item, outlets })
    await screen.findByTestId('release-editor')
    await waitFor(() => expect(within(orgSelect()).getAllByRole('option').length).toBeGreaterThan(1))
    fireEvent.change(screen.getByTestId('release-newsroom-org'), { target: { value: bare.id } })
    fireEvent.click(screen.getByTestId('release-newsroom-button'))
    await lockByConflict(item)
    const room = mockCreateOutlet({
      slug: 'locked-room', name: bare.displayName,
      parentOutletId: outlets.find(o => o.channelId === 'press' && o.parentOutletId === null)?.id ?? null,
      pairedPersonaId: bare.id, skinKey: 'wire-room',
    })
    await act(async () => { create.resolve(room) })
    expect((await screen.findByTestId('release-newsroom-error')).textContent)
      .toMatch(/was created.*choose the organization again/i)
  }, 15_000)
})

describe('a reopened org without a newsroom (W-3) and the re-file notice (S-1)', () => {
  it('offers to create a newsroom for the CURRENT org', async () => {
    const { outlets, a, bare } = await setup()
    const item = await contentMock.create({
      ...blankDraft('release', newsroomFor(outlets, a.id)?.id ?? ''),
      headline: 'Bare org',
      payload: { orgPersonaId: bare.id },
    })
    await renderEditorView({ item, outlets })
    await waitFor(() => expect(screen.getByTestId('release-org-problem')).toBeTruthy())
    const options = within(screen.getByTestId('release-newsroom-org')).getAllByRole('option')
    expect(options.some(option => (option as HTMLOptionElement).value === bare.id)).toBe(true)
    expect(screen.getByTestId('release-org-problem').textContent).toMatch(/Create a newsroom/)
  })

  it('tells the controller when it re-files a mismatched item on open', async () => {
    const { outlets, a, b } = await setup()
    const item = await contentMock.create({
      ...blankDraft('release', newsroomFor(outlets, a.id)?.id ?? ''),
      headline: 'Wrong room',
      payload: { orgPersonaId: b.id },
    })
    await renderEditorView({ item, outlets })
    await waitFor(() => expect(screen.getByTestId('release-refiled').textContent).toMatch(/Re-filed under/))
  })
})

describe('outlets not loaded (W-3, W-4)', () => {
  it('waits for outlets before the org can be chosen (W-3)', async () => {
    const { outlets, item } = await setup()
    const pending = deferred<StaffOutletDto[]>()
    vi.spyOn(contentMock, 'outlets').mockReturnValueOnce(pending.promise)
    await renderEditorView({ item, outlets })
    await screen.findByTestId('release-editor')
    expect(orgSelect().disabled).toBe(true)
    expect(screen.getByTestId('release-org-note').textContent).toMatch(/Loading organizations/)
    await act(async () => { pending.resolve(outlets) })
    await waitFor(() => expect(orgSelect().disabled).toBe(false))
  })

  it('shows an error with Retry when the outlets cannot be loaded (S-3)', async () => {
    const { outlets, item } = await setup()
    vi.spyOn(contentMock, 'outlets').mockRejectedValueOnce(new Error('offline'))
    await renderEditorView({ item, outlets })
    expect(await screen.findByTestId('release-outlets-error', {}, { timeout: 5000 })).toBeTruthy()
    fireEvent.click(screen.getByTestId('release-outlets-retry'))
    await waitFor(() => expect(orgSelect().disabled).toBe(false))
    expect(screen.queryByTestId('release-outlets-error')).toBeNull()
  }, 10_000)

  it('is not ready while the outlets are unknown', async () => {
    const { outlets, a } = await setup()
    const draft = {
      ...blankDraft('release', newsroomFor(outlets, a.id)?.id ?? ''),
      headline: 'x',
      payload: { orgPersonaId: a.id },
    }
    expect(releaseReadiness(draft)).toMatchObject({
      ready: false,
      message: expect.stringMatching(/Loading outlets/),
    })
    setKnownOutlets(outlets)
    expect(releaseReadiness(draft).ready).toBe(true)
  })

  it('the shell\'s Publish gate refuses a release whose org has no newsroom', async () => {
    const { outlets, a, bare } = await setup()
    // The bare org has no newsroom, so the form cannot re-file it: the gate must stop it.
    const item = await contentMock.create({
      ...blankDraft('release', newsroomFor(outlets, a.id)?.id ?? ''),
      headline: 'Wrong room',
      payload: { orgPersonaId: bare.id },
    })
    await renderEditorView({ item, outlets })
    await waitFor(() => expect(screen.getByTestId('release-org-problem')).toBeTruthy())
    fireEvent.click(screen.getByTestId('action-publish'))
    expect((await screen.findByTestId('action-errors')).textContent).toMatch(/no newsroom/i)
    expect(screen.queryByTestId('publish-dialog')).toBeNull()
  })
})

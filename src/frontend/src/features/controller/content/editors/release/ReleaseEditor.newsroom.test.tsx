/**
 * The release editor's org <-> newsroom rules (press-room story 13, gate-1 CR-001, W-001, W-002).
 * The server never checks that a release's outlet is its org's newsroom, so the editor must: a
 * switch on a SAVED draft re-files it (never to an empty outlet), an org without a newsroom cannot
 * be chosen (it can be given one), a reopened mismatch is re-filed or blocked, and a published
 * release's org is locked in revise mode. Also the read-only render of a DRAFT release.
 */
import './registerReleaseEditor'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { SEEDED_PERSONAS } from '@/features/personas'
import { contentMock, resetContentMock } from '../../contentMock'
import { renderEditorView } from '../../contentTestKit'
import { blankDraft } from '../../draftModel'
import { installProseMirrorPolyfills } from '../../article/articleTestSetup'
import { AUTOSAVE_DELAY_MS } from '../../useDraftEditor'
import { releaseReadiness } from './releaseModel'
import { newsroomFor, setKnownOutlets } from './releaseOutlets'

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
  setKnownOutlets(null)
})

async function setup() {
  const outlets = await contentMock.outlets()
  const withRoom = ORGS.filter(org => newsroomFor(outlets, org.id) !== undefined)
  const without = ORGS.filter(org => newsroomFor(outlets, org.id) === undefined)
  const [a, b] = withRoom
  const [bare] = without
  if (!a || !b || !bare) throw new Error('fixtures need two orgs with a newsroom and one without')
  return { outlets, a, b, bare }
}

async function saved(orgId: string, outletId: string, publish = false) {
  const draft = blankDraft('release', outletId)
  const item = await contentMock.create({
    ...draft, headline: 'Boil notice', payload: { orgPersonaId: orgId },
  })
  return publish ? (await contentMock.publish(item.id, null)).item : item
}

const orgSelect = () => screen.getByTestId('release-org') as HTMLSelectElement
async function ready() {
  await screen.findByTestId('release-editor')
  await waitFor(() => expect(within(orgSelect()).getAllByRole('option').length).toBeGreaterThan(1))
}

describe('org switch on a saved draft (CR-001)', () => {
  it('re-files it under the new org\'s newsroom and saves both together', async () => {
    const { outlets, a, b } = await setup()
    const roomA = newsroomFor(outlets, a.id)
    const roomB = newsroomFor(outlets, b.id)
    const item = await saved(a.id, roomA?.id ?? '')
    await renderEditorView({ item, outlets })
    await ready()
    fireEvent.change(orgSelect(), { target: { value: b.id } })
    await waitFor(async () => {
      const now = (await contentMock.list({ channel: '', outletId: '', status: '', kind: 'release' }))
        .find(row => row.id === item.id)
      expect(now?.outlet.id).toBe(roomB?.id)
      expect(now?.payload).toMatchObject({ orgPersonaId: b.id })
    }, { timeout: AUTOSAVE_DELAY_MS + 3000 })
  }, 10_000)

  it('lists an org without a newsroom as disabled and never switches to it', async () => {
    const { outlets, a, bare } = await setup()
    const item = await saved(a.id, newsroomFor(outlets, a.id)?.id ?? '')
    await renderEditorView({ item, outlets })
    await ready()
    const option = within(orgSelect()).getByRole('option', { name: new RegExp(`${bare.displayName}.*no newsroom`) })
    expect((option as HTMLOptionElement).disabled).toBe(true)
    fireEvent.change(orgSelect(), { target: { value: bare.id } })
    expect(orgSelect().value).toBe(a.id)
  })
})

describe('reopening a mismatched item', () => {
  it('re-files an editable one under its org\'s newsroom', async () => {
    const { outlets, a, b } = await setup()
    const item = await saved(b.id, newsroomFor(outlets, a.id)?.id ?? '')
    await renderEditorView({ item, outlets })
    await ready()
    await waitFor(async () => {
      const now = (await contentMock.list({ channel: '', outletId: '', status: '', kind: 'release' }))
        .find(row => row.id === item.id)
      expect(now?.outlet.id).toBe(newsroomFor(outlets, b.id)?.id)
    }, { timeout: AUTOSAVE_DELAY_MS + 3000 })
  }, 10_000)

  it('shows the problem for an org with no newsroom and blocks readiness', async () => {
    const { outlets, a, bare } = await setup()
    const item = await saved(bare.id, newsroomFor(outlets, a.id)?.id ?? '')
    await renderEditorView({ item, outlets })
    await ready()
    expect((await screen.findByTestId('release-org-problem')).textContent).toMatch(/no newsroom/i)
    const draft = { ...blankDraft('release', item.outlet.id), headline: 'x', payload: { orgPersonaId: bare.id } }
    expect(releaseReadiness(draft).ready).toBe(false)
  })

  it('blocks readiness for a wrong outlet (publish path)', async () => {
    const { outlets, a, b } = await setup()
    setKnownOutlets(outlets)
    const wrong = { ...blankDraft('release', newsroomFor(outlets, a.id)?.id ?? ''), headline: 'x',
      payload: { orgPersonaId: b.id } }
    expect(releaseReadiness(wrong).message).toMatch(/different organization/)
    const right = { ...wrong, outletId: newsroomFor(outlets, b.id)?.id ?? '' }
    expect(releaseReadiness(right).ready).toBe(true)
  })
})

describe('revise mode', () => {
  it('locks the org and says why', async () => {
    const { outlets, a } = await setup()
    const item = await saved(a.id, newsroomFor(outlets, a.id)?.id ?? '', true)
    await renderEditorView({ item, outlets })
    await ready()
    fireEvent.click(await screen.findByTestId('action-revise'))
    expect(orgSelect().disabled).toBe(true)
    expect(screen.getByTestId('release-org-locked').textContent).toMatch(/permalink/)
  })
})

describe('create a newsroom (W-001)', () => {
  it('gives an org a newsroom and files the release under it', async () => {
    const { outlets, a, bare } = await setup()
    const item = await saved(a.id, newsroomFor(outlets, a.id)?.id ?? '')
    await renderEditorView({ item, outlets })
    await ready()
    fireEvent.change(screen.getByTestId('release-newsroom-org'), { target: { value: bare.id } })
    fireEvent.click(screen.getByTestId('release-newsroom-button'))
    await waitFor(() => expect(orgSelect().value).toBe(bare.id))
    const room = newsroomFor(await contentMock.outlets(), bare.id)
    expect(room?.name).toBe(bare.displayName)
    await waitFor(async () => {
      const now = (await contentMock.list({ channel: '', outletId: '', status: '', kind: 'release' }))
        .find(row => row.id === item.id)
      expect(now?.outlet.id).toBe(room?.id)
    }, { timeout: AUTOSAVE_DELAY_MS + 3000 })
  }, 10_000)

  it('is not offered to a read-only role', async () => {
    const { outlets, a } = await setup()
    const item = await saved(a.id, newsroomFor(outlets, a.id)?.id ?? '')
    access.canControl = false
    await renderEditorView({ item, outlets, canControl: false })
    await ready()
    expect(screen.queryByTestId('release-newsroom-create')).toBeNull()
  })
})

describe('read-only draft (W-002)', () => {
  it('shows a viewer a draft release with no mutating control', async () => {
    const { outlets, a } = await setup()
    const item = await saved(a.id, newsroomFor(outlets, a.id)?.id ?? '')
    access.canControl = false
    await renderEditorView({ item, outlets, canControl: false })
    await ready()
    expect(screen.queryByTestId('release-pdf-attach')).toBeNull()
    expect(screen.queryByTestId('release-pdf-remove')).toBeNull()
    expect(screen.queryByRole('toolbar')).toBeNull()
    expect(orgSelect().disabled).toBe(true)
    expect((screen.getByRole('textbox', { name: /Headline/ }) as HTMLInputElement).readOnly).toBe(true)
  })
})

describe('staff chrome (W-003)', () => {
  it('shows the console\'s save shortcut hint and sends no origin or acting human', async () => {
    const { outlets, a } = await setup()
    const create = vi.spyOn(contentMock, 'create')
    await renderEditorView({ item: null, kind: 'release', outlets })
    await ready()
    expect(screen.getByTestId('save-shortcut').textContent).toMatch(/S/)
    fireEvent.change(orgSelect(), { target: { value: a.id } })
    fireEvent.change(screen.getByRole('textbox', { name: /Headline/ }), { target: { value: 'Statement' } })
    await waitFor(() => expect(create).toHaveBeenCalled(), { timeout: AUTOSAVE_DELAY_MS + 3000 })
    // The server stamps origin 'controller' and the acting human from the staff session (COR-018).
    const body = create.mock.calls[0]?.[0] as unknown as Record<string, unknown>
    expect(body).not.toHaveProperty('origin')
    expect(body).not.toHaveProperty('actingHumanId')
    const made = (await contentMock.list({ channel: '', outletId: '', status: '', kind: 'release' }))
      .find(row => row.headline === 'Statement')
    expect(made?.origin).toBe('controller')
    create.mockRestore()
  }, 10_000)
})

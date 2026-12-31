/**
 * features/controller/content/ContentEditorView.test.tsx
 * ---------------------------------------------------------------------------
 * The editor view against the REAL in-memory server (`contentMock`), story 17 + its Gate-1 review:
 *
 *   H-1  a kind with NO registered editor still opens and every lifecycle action works (retract,
 *        restore, unschedule, delete, feature; an engine draft is publishable); only editing needs
 *        an editor (no Save, no Revise, a placeholder where the editor would be);
 *   H-2  `onChange` + `onSave` in one handler, then Publish: the published text is the new text;
 *   M-2  Back flushes a pending save; a held revise draft / failed save asks before discarding;
 *   M-3  publishing a scheduled item KEEPS its schedule-time options by default (sends none);
 *        Replace sends explicit ones; Unschedule asks and says what is kept;
 *   M-4  a background-tag-only revise does not move the Updated stamp (a payload change does);
 *   M-6  a conflict makes the editor read-only; Overwrite asks, then re-sends what was typed;
 *   editor contract: `draftEpoch`, `outlet`, `isReadyToPublish`, `readOnly`;
 *   Low 2/3/4: draft rank validation, rank re-sync on adopt, no disabled outlets offered;
 *   plus the dialogs' guards through the view (retract type-to-confirm, restore, delete),
 *   "Add to inject queue" absent until story 16 registers its handler, and one axe pass.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { clearContentInjectAttachForTests, registerContentInjectAttach } from './contentInjectSeam'
import { contentMock, contentMockControls, resetContentMock } from './contentMock'
import {
  DRAFT_ID,
  ENGINE_ID,
  SCHEDULED_ID,
  TestEditor,
  firstWithStatus,
  outletsOf,
  renderEditorView,
  serverItem,
} from './contentTestKit'
import { registerContentKindEditor, resetContentKindEditorsForTests } from './kindEditors'
import { ContentApiError } from './types'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'

// Every switch ON (#936): these tests cover the full UI whatever `offeredFeatures.ts` says today.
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

beforeEach(() => {
  resetContentMock()
  resetContentKindEditorsForTests()
  clearContentInjectAttachForTests()
})

afterEach(() => {
  vi.restoreAllMocks()
  resetContentKindEditorsForTests()
  clearContentInjectAttachForTests()
})

const click = (testId: string): void => { fireEvent.click(screen.getByTestId(testId)) }
const rankOnServer = (id: string): number | null | undefined =>
  contentMockControls.snapshot().find(item => item.id === id)?.featuredRank
const serverStatus = (id: string): string | undefined =>
  contentMockControls.snapshot().find(item => item.id === id)?.status

describe('side-effect warnings on every action (weather 04 CR-B)', () => {
  it('shows a retract\'s, a restore\'s and a delete\'s warnings in the notice', async () => {
    const published = firstWithStatus('published')
    const retract = contentMock.retract.bind(contentMock)
    const restore = contentMock.restore.bind(contentMock)
    vi.spyOn(contentMock, 'retract').mockImplementation(async id =>
      ({ ...await retract(id), sideEffectWarnings: ['alert: lifecycle_busy. Check later.'] }))
    vi.spyOn(contentMock, 'restore').mockImplementation(async id =>
      ({ ...await restore(id), sideEffectWarnings: ['alert: lifecycle_failed.'] }))
    const { onNotice } = await renderEditorView({ item: published })

    click('action-retract')
    fireEvent.change(await screen.findByTestId('retract-confirm-input'), { target: { value: 'retract' } })
    fireEvent.click(screen.getByTestId('retract-dialog-confirm'))
    await waitFor(() => expect(onNotice).toHaveBeenLastCalledWith(
      'Retracted. Participants now see a notice that it was retracted. alert: lifecycle_busy. Check later.'))

    click('action-restore')
    fireEvent.click(await screen.findByTestId('restore-dialog-confirm'))
    await waitFor(() => expect(onNotice).toHaveBeenLastCalledWith(
      'Restored. It is live for participants again. alert: lifecycle_failed.'))
  })

  it('shows the plain notice when there is nothing to report', async () => {
    const published = firstWithStatus('published')
    const { onNotice } = await renderEditorView({ item: published })
    click('action-retract')
    fireEvent.change(await screen.findByTestId('retract-confirm-input'), { target: { value: 'retract' } })
    fireEvent.click(screen.getByTestId('retract-dialog-confirm'))
    await waitFor(() => expect(onNotice).toHaveBeenLastCalledWith(
      'Retracted. Participants now see a notice that it was retracted.'))
  })

  it('shows a delete\'s warnings', async () => {
    vi.spyOn(contentMock, 'remove').mockResolvedValue(['alert: lifecycle_failed.'])
    const scheduled = serverItem(SCHEDULED_ID)
    const { onNotice } = await renderEditorView({ item: scheduled })
    click('action-delete')
    fireEvent.click(await screen.findByTestId('delete-dialog-confirm'))
    await waitFor(() => expect(onNotice).toHaveBeenLastCalledWith(
      `Deleted "${scheduled.headline}". alert: lifecycle_failed.`))
  })

  it('shows a revise\'s warnings', async () => {
    registerContentKindEditor('article', TestEditor)
    const revise = contentMock.revise.bind(contentMock)
    vi.spyOn(contentMock, 'revise').mockImplementation(async (id, body) =>
      ({ ...await revise(id, body), sideEffectWarnings: ['alert: kept_superseded.'] }))
    const { onNotice } = await renderEditorView({ item: firstWithStatus('published') })
    fireEvent.change(screen.getByLabelText('Test headline'), { target: { value: 'Corrected' } })
    click('action-revise')
    await screen.findByTestId('revise-dialog')
    fireEvent.click(screen.getByTestId('revise-kind-silent_rewrite'))
    fireEvent.click(screen.getByTestId('revise-dialog-confirm'))
    await waitFor(() => expect(onNotice).toHaveBeenLastCalledWith(
      'Revision published. alert: kept_superseded.'))
  })

  it('shows a schedule\'s and an unschedule\'s warnings (the owned-options note)', async () => {
    const schedule = contentMock.schedule.bind(contentMock)
    const unschedule = contentMock.unschedule.bind(contentMock)
    vi.spyOn(contentMock, 'schedule').mockImplementation(async (id, body) =>
      ({ ...await schedule(id, body), sideEffectWarnings: ['options: ignored.'] }))
    vi.spyOn(contentMock, 'unschedule').mockImplementation(async id =>
      ({ ...await unschedule(id), sideEffectWarnings: ['alert: lifecycle_failed.'] }))
    const { onNotice } = await renderEditorView({ item: serverItem(DRAFT_ID) })

    click('action-schedule')
    fireEvent.change(await screen.findByTestId('schedule-time'), { target: { value: '2099-06-01T10:00' } })
    fireEvent.click(screen.getByTestId('schedule-dialog-confirm'))
    await waitFor(() => expect(onNotice).toHaveBeenLastCalledWith(
      'Scheduled. It publishes at the scenario time you chose. options: ignored.'))

    click('action-unschedule')
    fireEvent.click(await screen.findByTestId('unschedule-dialog-confirm'))
    await waitFor(() => expect(onNotice).toHaveBeenLastCalledWith(
      'Unscheduled. It is a draft again. alert: lifecycle_failed.'))
  })
})

describe('no editor registered (H-1)', () => {
  it('shows the placeholder and no Save, no Revise, but the lifecycle actions work', async () => {
    const published = firstWithStatus('published')
    await renderEditorView({ item: published })
    expect(screen.getByTestId('no-editor-row').textContent).toMatch(/No editor for this kind/)
    expect(screen.queryByTestId('action-save')).toBeNull()
    expect(screen.queryByTestId('action-revise')).toBeNull()
    expect(screen.getByTestId('action-retract')).toBeTruthy()

    click('action-retract')
    const confirm = await screen.findByTestId('retract-dialog-confirm') as HTMLButtonElement
    expect(confirm.disabled).toBe(true) // type-to-confirm guard
    fireEvent.change(screen.getByTestId('retract-confirm-input'), { target: { value: 'retract' } })
    expect(confirm.disabled).toBe(false)
    fireEvent.click(confirm)
    await waitFor(() => expect(serverStatus(published.id)).toBe('retracted'))

    // Now retracted: Restore works through its own confirmation.
    click('action-restore')
    fireEvent.click(await screen.findByTestId('restore-dialog-confirm'))
    await waitFor(() => expect(serverStatus(published.id)).toBe('published'))
  })

  it('features and unfeatures a published item', async () => {
    const published = firstWithStatus('published')
    await renderEditorView({ item: published })
    fireEvent.change(screen.getByTestId('shell-featured-rank'), { target: { value: '3' } })
    click('feature-set')
    await waitFor(() => expect(rankOnServer(published.id)).toBe(3))
    click('feature-clear')
    await waitFor(() => expect(rankOnServer(published.id)).toBeNull())
  })

  it('unschedules (with a confirmation) and deletes a scheduled item', async () => {
    await renderEditorView({ item: serverItem(SCHEDULED_ID) })
    click('action-unschedule')
    expect(await screen.findByTestId('unschedule-dialog')).toBeTruthy()
    fireEvent.click(screen.getByTestId('unschedule-dialog-confirm'))
    await waitFor(() => expect(serverStatus(SCHEDULED_ID)).toBe('draft'))

    click('action-delete')
    fireEvent.click(await screen.findByTestId('delete-dialog-confirm'))
    await waitFor(() =>
      expect(contentMockControls.snapshot().some(item => item.id === SCHEDULED_ID)).toBe(false))
  })

  it('publishes an engine draft with no editor registered', async () => {
    await renderEditorView({ item: serverItem(ENGINE_ID) })
    expect(screen.getByTestId('engine-draft-flag')).toBeTruthy()
    click('action-publish')
    fireEvent.click(await screen.findByTestId('publish-dialog-confirm'))
    await waitFor(() => expect(serverStatus(ENGINE_ID)).toBe('published'))
  })

  it('cancelling a confirmation changes nothing', async () => {
    await renderEditorView({ item: serverItem(SCHEDULED_ID) })
    click('action-unschedule')
    fireEvent.click(await screen.findByTestId('unschedule-dialog-cancel'))
    expect(serverStatus(SCHEDULED_ID)).toBe('scheduled')
  })
})

describe('change then save then publish (H-2)', () => {
  it('publishes the text saved in the same handler, not the stale text', async () => {
    registerContentKindEditor('article', TestEditor)
    const update = vi.spyOn(contentMock, 'update')
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    click('ed-change-and-save')
    click('action-publish')
    fireEvent.click(await screen.findByTestId('publish-dialog-confirm'))
    await waitFor(() => expect(serverStatus(DRAFT_ID)).toBe('published'))
    expect(update).toHaveBeenCalledTimes(1)
    expect(update.mock.calls[0]?.[1].headline).toBe('Changed and saved in one handler')
    expect(serverItem(DRAFT_ID).headline).toBe('Changed and saved in one handler')
  })
})

describe('leaving the editor (M-2)', () => {
  it('Back flushes a pending draft before it leaves', async () => {
    registerContentKindEditor('article', TestEditor)
    const { onBack } = await renderEditorView({ item: serverItem(DRAFT_ID) })
    fireEvent.change(screen.getByLabelText('Test headline'), { target: { value: 'Typed then Back' } })
    click('editor-back')
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1))
    expect(serverItem(DRAFT_ID).headline).toBe('Typed then Back')
  })

  it('Back with nothing pending leaves at once', async () => {
    registerContentKindEditor('article', TestEditor)
    const { onBack } = await renderEditorView({ item: serverItem(DRAFT_ID) })
    click('editor-back')
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('a held revise draft asks before it is discarded, and discards only on confirm', async () => {
    registerContentKindEditor('article', TestEditor)
    const update = vi.spyOn(contentMock, 'update')
    const { onBack } = await renderEditorView({ item: firstWithStatus('published') })
    fireEvent.change(screen.getByLabelText('Test headline'), { target: { value: 'Held edit' } })
    click('editor-back')
    expect(await screen.findByTestId('discard-dialog')).toBeTruthy()
    expect(onBack).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('discard-dialog-cancel'))
    expect(screen.queryByTestId('discard-dialog')).toBeNull()
    click('editor-back')
    fireEvent.click(await screen.findByTestId('discard-dialog-confirm'))
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1))
    expect(update).not.toHaveBeenCalled()
  })
})

describe('publishing a scheduled item (M-3)', () => {
  it('keeps the schedule-time options by default: the call carries none', async () => {
    registerContentKindEditor('article', TestEditor)
    const publish = vi.spyOn(contentMock, 'publish')
    await renderEditorView({ item: serverItem(SCHEDULED_ID) })
    click('action-publish')
    await screen.findByTestId('publish-dialog')
    expect((screen.getByTestId('publish-keep-options') as HTMLInputElement).checked).toBe(true)
    expect(screen.queryByTestId('publish-options')).toBeNull()
    fireEvent.click(screen.getByTestId('publish-dialog-confirm'))
    await waitFor(() => expect(serverStatus(SCHEDULED_ID)).toBe('published'))
    expect(publish).toHaveBeenCalledWith(SCHEDULED_ID, null)
  })

  it('Replace reveals the options and sends explicit ones', async () => {
    registerContentKindEditor('article', TestEditor)
    const publish = vi.spyOn(contentMock, 'publish')
    await renderEditorView({ item: serverItem(SCHEDULED_ID) })
    click('action-publish')
    await screen.findByTestId('publish-dialog')
    fireEvent.click(screen.getByTestId('publish-replace-options'))
    expect(screen.getByTestId('publish-options')).toBeTruthy()
    fireEvent.click(screen.getByTestId('publish-dialog-confirm'))
    await waitFor(() => expect(serverStatus(SCHEDULED_ID)).toBe('published'))
    expect(publish).toHaveBeenCalledWith(SCHEDULED_ID, { alert: null, pairedPost: null })
  })

  it('a draft always sends explicit options (what you see is what happens)', async () => {
    registerContentKindEditor('article', TestEditor)
    const publish = vi.spyOn(contentMock, 'publish')
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    click('action-publish')
    await screen.findByTestId('publish-dialog')
    expect(screen.queryByTestId('publish-keep-options')).toBeNull()
    fireEvent.click(screen.getByTestId('publish-dialog-confirm'))
    await waitFor(() => expect(serverStatus(DRAFT_ID)).toBe('published'))
    expect(publish).toHaveBeenCalledWith(DRAFT_ID, { alert: null, pairedPost: null })
  })

  it('Unschedule says what happens to the delivery options', async () => {
    await renderEditorView({ item: serverItem(SCHEDULED_ID) })
    click('action-unschedule')
    const dialog = await screen.findByTestId('unschedule-dialog')
    expect(dialog.textContent).toMatch(/delivery options/)
    expect(dialog.textContent).toMatch(/go(es)? back to a draft/)
  })
})

describe('revise and the Updated stamp (M-4)', () => {
  async function openRevise(change: () => void) {
    registerContentKindEditor('article', TestEditor)
    const revise = vi.spyOn(contentMock, 'revise')
    const published = firstWithStatus('published')
    await renderEditorView({ item: published })
    change()
    click('action-revise')
    await screen.findByTestId('revise-dialog')
    return { revise, published }
  }

  it('a background-tag-only revise defaults to NOT moving the Updated stamp', async () => {
    const { revise, published } = await openRevise(() => click('shell-background'))
    expect((screen.getByTestId('revise-touch-stamp') as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByTestId('revise-kind-silent_rewrite'))
    fireEvent.click(screen.getByTestId('revise-dialog-confirm'))
    await waitFor(() => expect(revise).toHaveBeenCalledTimes(1))
    expect(revise.mock.calls[0]?.[1].touchUpdatedStamp).toBe(false)
    expect(serverItem(published.id).updatedScenarioTime).toBe(published.updatedScenarioTime)
  })

  it('a payload change starts CHECKED (a payload can be participant-visible) but may be unchecked', async () => {
    const { revise } = await openRevise(() => click('ed-payload'))
    const box = screen.getByTestId('revise-touch-stamp') as HTMLInputElement
    expect(box.checked).toBe(true)
    fireEvent.click(box)
    expect(screen.getByTestId('revise-touch-note').textContent).toMatch(/staff-only change/)
    fireEvent.click(screen.getByTestId('revise-kind-silent_rewrite'))
    fireEvent.click(screen.getByTestId('revise-dialog-confirm'))
    await waitFor(() => expect(revise.mock.calls[0]?.[1].touchUpdatedStamp).toBe(false))
  })

  it('a text change keeps the stamp and sends no flag; the choice can be flipped by hand', async () => {
    const { revise } = await openRevise(() => {
      fireEvent.change(screen.getByLabelText('Test headline'), { target: { value: 'Corrected headline' } })
    })
    const box = screen.getByTestId('revise-touch-stamp') as HTMLInputElement
    expect(box.checked).toBe(true)
    fireEvent.click(screen.getByTestId('revise-kind-silent_rewrite'))
    fireEvent.click(screen.getByTestId('revise-dialog-confirm'))
    await waitFor(() => expect(revise).toHaveBeenCalledTimes(1))
    expect(revise.mock.calls[0]?.[1]).not.toHaveProperty('touchUpdatedStamp')
  })

  it('unchecking by hand sends touchUpdatedStamp: false and says what participants will not see', async () => {
    const { revise } = await openRevise(() => {
      fireEvent.change(screen.getByLabelText('Test headline'), { target: { value: 'Quiet fix' } })
    })
    fireEvent.click(screen.getByTestId('revise-touch-stamp'))
    expect(screen.getByTestId('revise-touch-note').textContent).toMatch(/no "Updated" time/)
    fireEvent.click(screen.getByTestId('revise-kind-silent_rewrite'))
    fireEvent.click(screen.getByTestId('revise-dialog-confirm'))
    await waitFor(() => expect(revise.mock.calls[0]?.[1].touchUpdatedStamp).toBe(false))
  })

  it('an update revise needs a note (the guard) before it can be sent', async () => {
    await openRevise(() => click('shell-background'))
    expect((screen.getByTestId('revise-dialog-confirm') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByTestId('revise-note'), { target: { value: 'Why it changed' } })
    expect((screen.getByTestId('revise-dialog-confirm') as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('version conflict (M-6)', () => {
  async function conflicted() {
    registerContentKindEditor('article', TestEditor)
    const view = await renderEditorView({ item: serverItem(DRAFT_ID) })
    contentMockControls.touchBehindBack(DRAFT_ID)
    fireEvent.change(screen.getByLabelText('Test headline'), { target: { value: 'My version' } })
    click('action-save')
    await screen.findByTestId('conflict-banner')
    return view
  }

  it('makes the editor read-only while the conflict stands', async () => {
    await conflicted()
    expect(screen.getByTestId('test-editor').getAttribute('data-readonly')).toBe('true')
    expect((screen.getByTestId('action-publish') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId('action-save') as HTMLButtonElement).disabled).toBe(true)
  })

  it('Overwrite asks first, then re-sends what was typed over the server version', async () => {
    await conflicted()
    click('conflict-overwrite')
    expect(await screen.findByTestId('overwrite-dialog')).toBeTruthy()
    expect(serverItem(DRAFT_ID).headline).not.toBe('My version')
    fireEvent.click(screen.getByTestId('overwrite-dialog-confirm'))
    await waitFor(() => expect(screen.queryByTestId('conflict-banner')).toBeNull())
    expect(serverItem(DRAFT_ID).headline).toBe('My version')
    expect(screen.getByTestId('test-editor').getAttribute('data-readonly')).toBe('false')
  })

  it('Reload still discards what was typed and bumps the editor epoch', async () => {
    await conflicted()
    const epoch = Number(screen.getByTestId('test-editor').getAttribute('data-epoch'))
    click('conflict-reload')
    await waitFor(() => expect(screen.queryByTestId('conflict-banner')).toBeNull())
    expect((screen.getByLabelText('Test headline') as HTMLInputElement).value)
      .toBe(serverItem(DRAFT_ID).headline)
    expect(Number(screen.getByTestId('test-editor').getAttribute('data-epoch'))).toBe(epoch + 1)
  })

  it('Cancel on the Overwrite confirmation leaves the conflict in place', async () => {
    await conflicted()
    click('conflict-overwrite')
    fireEvent.click(await screen.findByTestId('overwrite-dialog-cancel'))
    expect(screen.getByTestId('conflict-banner')).toBeTruthy()
  })
})

describe('the editor contract', () => {
  it('passes the outlet and an epoch that does not move while typing', async () => {
    registerContentKindEditor('article', TestEditor)
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    const editor = screen.getByTestId('test-editor')
    expect(editor.getAttribute('data-outlet')).toBe(serverItem(DRAFT_ID).outlet.name)
    const epoch = editor.getAttribute('data-epoch')
    fireEvent.change(screen.getByLabelText('Test headline'), { target: { value: 'typing' } })
    expect(screen.getByTestId('test-editor').getAttribute('data-epoch')).toBe(epoch)
  })

  it('shows server validation messages in the view and hands them to the editor', async () => {
    registerContentKindEditor('article', TestEditor)
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    vi.spyOn(contentMock, 'update').mockRejectedValueOnce(
      new ContentApiError('invalid', 400, ['Headline is too long.', 'Pick a category.']),
    )
    fireEvent.change(screen.getByLabelText('Test headline'), { target: { value: 'ok' } })
    click('action-save')
    expect((await screen.findByTestId('validation-messages')).textContent)
      .toMatch(/Headline is too long\..*Pick a category\./)
    const handedOn = within(screen.getByTestId('ed-validation')).getAllByRole('listitem')
    expect(handedOn.map(entry => entry.textContent)).toEqual(['Headline is too long.', 'Pick a category.'])
  })

  it('isReadyToPublish vetoes Publish and Schedule with its message, then lets them through', async () => {
    registerContentKindEditor('article', TestEditor, {
      isReadyToPublish: draft => draft.headline.length >= 60
        ? { ready: true }
        : { ready: false, message: 'The headline needs at least 60 characters.' },
    })
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    click('action-publish')
    expect((await screen.findByTestId('action-errors')).textContent).toMatch(/at least 60 characters/)
    // The reason sits far above the action bar on a real draft, so it is brought into view.
    // The scroll runs in an effect, which can come after the message is already in the page.
    await waitFor(() => expect(scrolled).toHaveBeenCalled())
    expect(screen.queryByTestId('publish-dialog')).toBeNull()
    click('action-schedule')
    await waitFor(() => expect(screen.getByTestId('action-errors').textContent).toMatch(/60 characters/))
    expect(screen.queryByTestId('schedule-dialog')).toBeNull()

    fireEvent.change(screen.getByLabelText('Test headline'), {
      target: { value: 'A headline that is comfortably long enough to pass the sixty character test' },
    })
    click('action-publish')
    expect(await screen.findByTestId('publish-dialog')).toBeTruthy()
  })

  it('a retracted item is read-only for the editor and offers Restore only', async () => {
    const retracted = firstWithStatus('retracted')
    registerContentKindEditor(retracted.kind, TestEditor)
    await renderEditorView({ item: retracted })
    expect(screen.getByTestId('test-editor').getAttribute('data-readonly')).toBe('true')
    expect(screen.getByTestId('action-restore')).toBeTruthy()
    expect(screen.queryByTestId('action-save')).toBeNull()
  })
})

describe('featured rank and the background tag', () => {
  it('refuses an invalid draft rank (0, negative, fractional), blocks Save and Publish, applies a valid one', async () => {
    registerContentKindEditor('article', TestEditor)
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    const rank = screen.getByTestId('shell-featured-rank')
    for (const bad of ['0', '-2', '1.5']) {
      fireEvent.change(rank, { target: { value: bad } })
      expect(screen.getByText(/whole number, 1 or more\. Not applied\./)).toBeTruthy()
      expect((screen.getByTestId('action-save') as HTMLButtonElement).disabled).toBe(true)
      expect((screen.getByTestId('action-publish') as HTMLButtonElement).disabled).toBe(true)
    }
    fireEvent.change(rank, { target: { value: '4' } })
    expect((screen.getByTestId('action-save') as HTMLButtonElement).disabled).toBe(false)
    click('action-save')
    await waitFor(() => expect(serverItem(DRAFT_ID).featuredRank).toBe(4))
  })

  it('refuses an invalid published-item rank with the same rule', async () => {
    await renderEditorView({ item: firstWithStatus('published') })
    fireEvent.change(screen.getByTestId('shell-featured-rank'), { target: { value: '0' } })
    expect((screen.getByTestId('feature-set') as HTMLButtonElement).disabled).toBe(true)
  })

  it('re-syncs the rank box to the server value after the item is adopted', async () => {
    const published = firstWithStatus('published')
    await renderEditorView({ item: published })
    vi.spyOn(contentMock, 'feature').mockResolvedValueOnce({ ...published, featuredRank: 4, version: published.version + 1 })
    fireEvent.change(screen.getByTestId('shell-featured-rank'), { target: { value: '9' } })
    click('feature-set')
    await waitFor(() =>
      expect((screen.getByTestId('shell-featured-rank') as HTMLInputElement).value).toBe('4'))
  })

  it('saves the background tag with the draft', async () => {
    registerContentKindEditor('article', TestEditor)
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    click('shell-background')
    click('action-save')
    await waitFor(() => expect(serverItem(DRAFT_ID).background).toBe(true))
  })
})

describe('outlets and personas', () => {
  it('does not offer a disabled outlet (but keeps the chosen one visible)', async () => {
    registerContentKindEditor('article', TestEditor)
    const outlets = await outletsOf('news')
    const first = outlets[0]
    if (!first) throw new Error('no news outlet')
    const disabled = { ...first, id: 'outlet-disabled', name: 'Retired Gazette', enabled: false }
    await renderEditorView({ item: null, kind: 'article', outlets: [first, disabled] })
    const options = within(screen.getByTestId('shell-outlet')).getAllByRole('option').map(o => o.textContent)
    expect(options).toContain(first.name)
    expect(options).not.toContain('Retired Gazette')
  })

  it('keeps the Outlet label above the select when there is no outlet to default to', async () => {
    registerContentKindEditor('article', TestEditor)
    await renderEditorView({ item: null, kind: 'article', outlets: [] })
    const select = screen.getByTestId('shell-outlet')
    expect(select).toHaveValue('')
    expect(document.querySelector(`label[for="${select.id}"]`))
      .toHaveAttribute('data-shrink', 'true')
  })
})

describe('"Add to inject queue" (story 16 seam)', () => {
  it('is absent until registerContentInjectAttach is called, and present after', async () => {
    registerContentKindEditor('article', TestEditor)
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    expect(screen.queryByTestId('action-attach')).toBeNull()
    registerContentInjectAttach(async () => undefined)
    expect(await screen.findByTestId('action-attach')).toBeTruthy()
  })

  it('keeps the Assignee label above the select while it reads "Unassigned"', async () => {
    registerContentKindEditor('article', TestEditor)
    registerContentInjectAttach(async () => undefined)
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    fireEvent.click(await screen.findByTestId('action-attach'))
    const select = await screen.findByTestId('attach-assignee')
    expect(select).toHaveValue('')
    expect(document.querySelector(`label[for="${select.id}"]`))
      .toHaveAttribute('data-shrink', 'true')
  })
})

describe('accessibility', () => {
  it('has no serious axe violation in the editor view', async () => {
    registerContentKindEditor('article', TestEditor)
    const { container } = await renderEditorView({ item: serverItem(DRAFT_ID) })
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})

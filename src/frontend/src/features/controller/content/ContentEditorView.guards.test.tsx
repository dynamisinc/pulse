/**
 * features/controller/content/ContentEditorView.guards.test.tsx
 * ---------------------------------------------------------------------------
 * The editor view's final-review guards, against the real in-memory server (`contentMock`):
 *
 *   M1  an edit made while Publish is still saving is saved too: the dialog opens on the latest
 *       text (editor read-only meanwhile), publishes it, and no PUT trails the publish;
 *   M2  leaving with unsaved text is blocked (router blocker + beforeunload): a blocked navigation
 *       saves first and proceeds, or asks "Leave without saving?" when the save fails; no guard
 *       when nothing is at risk;
 *   M3  Set rank / Unfeature keep a held revise edit (and do not move `draftEpoch`);
 *   M5  "Keep what was chosen when this was scheduled" says it may raise an alert or post;
 *   M6  Publish / Retract re-read the item: a changed version shows a notice, a changed status
 *       disables the confirm and says why;
 *   L1  the Overwrite text says what really happens when the other person published.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, Link, RouterProvider } from 'react-router-dom'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { ContentEditorView } from './ContentEditorView'
import { contentMock, contentMockControls, resetContentMock } from './contentMock'
import {
  DRAFT_ID,
  SCHEDULED_ID,
  TestEditor,
  firstWithStatus,
  outletsOf,
  renderEditorView,
  serverItem,
} from './contentTestKit'
import { registerContentKindEditor, resetContentKindEditorsForTests } from './kindEditors'
import { ContentApiError } from './types'
import { AUTOSAVE_DELAY_MS } from './useDraftEditor'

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

const auth = vi.hoisted(() => ({ session: { role: 'controller' } as object | undefined }))
vi.mock('@/core/auth', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth')>()),
  useOptionalSession: () => auth.session,
}))

beforeEach(() => {
  auth.session = { role: 'controller' }
  resetContentMock()
  resetContentKindEditorsForTests()
})

afterEach(() => {
  vi.restoreAllMocks()
  resetContentKindEditorsForTests()
})

const click = (testId: string): void => { fireEvent.click(screen.getByTestId(testId)) }
const typeHeadline = (value: string): void => {
  fireEvent.change(screen.getByLabelText('Test headline'), { target: { value } })
}
const serverStatus = (id: string): string | undefined =>
  contentMockControls.snapshot().find(item => item.id === id)?.status
const rankOnServer = (id: string): number | null | undefined =>
  contentMockControls.snapshot().find(item => item.id === id)?.featuredRank
const nextTick = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

describe('Publish waits for the latest text (M1)', () => {
  it('saves an edit typed while Publish was saving, publishes it, and sends no trailing PUT', async () => {
    registerContentKindEditor('article', TestEditor)
    const real = contentMock.update
    const gates: (() => void)[] = []
    const gated = (): Promise<void> => new Promise<void>(resolve => { gates.push(resolve) })
    const update = vi.spyOn(contentMock, 'update')
      .mockImplementationOnce(async (id, body) => { await gated(); return real(id, body) })
      .mockImplementationOnce(async (id, body) => { await gated(); return real(id, body) })
    const headlineAtPublish: string[] = []
    const realPublish = contentMock.publish
    vi.spyOn(contentMock, 'publish').mockImplementation(async (id, options) => {
      headlineAtPublish.push(serverItem(id).headline)
      return realPublish(id, options)
    })
    await renderEditorView({ item: serverItem(DRAFT_ID) })

    click('ed-change-and-save') // PUT 1 is now in flight
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    typeHeadline('two') // an edit during the save
    click('action-publish') // saving, then re-reading, then the dialog
    await waitFor(() =>
      expect(screen.getByTestId('test-editor').getAttribute('data-readonly')).toBe('true'))

    await act(async () => { gates[0]?.() }) // PUT 1 lands; the queued save sends 'two' as PUT 2
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2))
    click('ed-late') // another edit while PUT 2 is in flight (bypasses the read-only input)
    await act(async () => { gates[1]?.() })

    fireEvent.click(await screen.findByTestId('publish-dialog-confirm'))
    await waitFor(() => expect(serverStatus(DRAFT_ID)).toBe('published'))
    expect(headlineAtPublish).toEqual(['three'])
    expect(serverItem(DRAFT_ID).headline).toBe('three')
    await act(async () => { await nextTick(AUTOSAVE_DELAY_MS + 300) })
    expect(update.mock.calls.length).toBe(3) // no PUT after the publish
  })

  it('holds autosave and keeps the editor read-only while the dialog is open', async () => {
    registerContentKindEditor('article', TestEditor)
    const update = vi.spyOn(contentMock, 'update')
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    click('action-publish')
    await screen.findByTestId('publish-dialog')
    expect(screen.getByTestId('test-editor').getAttribute('data-readonly')).toBe('true')
    expect((screen.getByTestId('shell-background') as HTMLInputElement).disabled).toBe(true)
    typeHeadline('typed behind the dialog') // an editor that ignored readOnly
    await act(async () => { await nextTick(AUTOSAVE_DELAY_MS + 300) })
    expect(update).not.toHaveBeenCalled()
  })
})

describe('leaving with unsaved text (M2)', () => {
  async function mountInRouter(item = serverItem(DRAFT_ID)) {
    const outlets = await outletsOf()
    const router = createMemoryRouter([
      {
        path: '/',
        element: (
          <>
            <ContentEditorView
              kind="article"
              initialItem={item}
              outlets={outlets}
              canControl
              onBack={() => undefined}
              onNotice={() => undefined}
            />
            <Link to="/away" data-testid="go-away">away</Link>
          </>
        ),
      },
      { path: '/away', element: <div data-testid="away">away</div> },
    ])
    renderRunSheet(<RouterProvider router={router} />)
    await screen.findByTestId('content-editor-view')
    return router
  }

  it('saves first, then navigates, when the draft can be saved', async () => {
    registerContentKindEditor('article', TestEditor)
    await mountInRouter()
    typeHeadline('Saved on the way out')
    click('go-away')
    expect(await screen.findByTestId('away')).toBeTruthy()
    expect(serverItem(DRAFT_ID).headline).toBe('Saved on the way out')
  })

  it('asks "Leave without saving?" when the save is refused; Cancel stays, Discard leaves', async () => {
    registerContentKindEditor('article', TestEditor)
    const update = vi.spyOn(contentMock, 'update')
      .mockRejectedValue(new ContentApiError('invalid', 400, ['Headline is too long.']))
    await mountInRouter()
    typeHeadline('Refused text')
    click('go-away')
    expect(await screen.findByTestId('leave-dialog')).toBeTruthy()
    fireEvent.click(screen.getByTestId('leave-dialog-cancel'))
    expect(screen.queryByTestId('away')).toBeNull()
    expect(screen.getByTestId('content-editor-view')).toBeTruthy()

    click('go-away')
    fireEvent.click(await screen.findByTestId('leave-dialog-confirm'))
    expect(await screen.findByTestId('away')).toBeTruthy()
    const callsWhenLeft = update.mock.calls.length
    await act(async () => { await nextTick(50) })
    expect(update.mock.calls.length).toBe(callsWhenLeft) // discarded text is not re-sent on unmount
  })

  it('asks (no save attempt) for a held revise draft', async () => {
    registerContentKindEditor('article', TestEditor)
    const update = vi.spyOn(contentMock, 'update')
    await mountInRouter(firstWithStatus('published'))
    typeHeadline('Held revise')
    click('go-away')
    expect(await screen.findByTestId('leave-dialog')).toBeTruthy()
    expect(update).not.toHaveBeenCalled()
  })

  it('never blocks, and never tries to save, once the session is gone (signed out)', async () => {
    registerContentKindEditor('article', TestEditor)
    const update = vi.spyOn(contentMock, 'update')
    await mountInRouter()
    auth.session = undefined
    typeHeadline('typed, then the session expired') // the re-render sees no session
    click('go-away')
    expect(await screen.findByTestId('away')).toBeTruthy()
    expect(screen.queryByTestId('leave-dialog')).toBeNull()
    expect(update).not.toHaveBeenCalled()
  })

  it('does not block when nothing is at risk', async () => {
    registerContentKindEditor('article', TestEditor)
    await mountInRouter()
    click('go-away')
    expect(await screen.findByTestId('away')).toBeTruthy()
    expect(screen.queryByTestId('leave-dialog')).toBeNull()
  })

  it('asks the browser to confirm closing the tab only while changes are at risk', async () => {
    registerContentKindEditor('article', TestEditor)
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    const clean = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(clean)
    expect(clean.defaultPrevented).toBe(false)
    typeHeadline('unsaved')
    const dirty = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(dirty)
    expect(dirty.defaultPrevented).toBe(true)
  })
})

describe('feature / unfeature keep held edits (M3)', () => {
  it('Set rank leaves a held revise edit and the editor epoch alone', async () => {
    registerContentKindEditor('article', TestEditor)
    const published = firstWithStatus('published')
    await renderEditorView({ item: published })
    typeHeadline('Held edit')
    const epoch = screen.getByTestId('test-editor').getAttribute('data-epoch')
    fireEvent.change(screen.getByTestId('shell-featured-rank'), { target: { value: '2' } })
    click('feature-set')
    await waitFor(() => expect(rankOnServer(published.id)).toBe(2))
    expect((screen.getByLabelText('Test headline') as HTMLInputElement).value).toBe('Held edit')
    expect(screen.getByTestId('test-editor').getAttribute('data-epoch')).toBe(epoch)
    click('feature-clear')
    await waitFor(() => expect(rankOnServer(published.id)).toBeNull())
    expect((screen.getByLabelText('Test headline') as HTMLInputElement).value).toBe('Held edit')
    expect(screen.getByTestId('save-status').textContent).toMatch(/held until you publish/)
  })
})

describe('the keep-options label (M5)', () => {
  it('says plainly that it may raise an alert or post, and that this screen cannot show which', async () => {
    registerContentKindEditor('article', TestEditor)
    await renderEditorView({ item: serverItem(SCHEDULED_ID) })
    click('action-publish')
    await screen.findByTestId('publish-dialog')
    expect(screen.getByText('Keep what was chosen when this was scheduled')).toBeTruthy()
    expect(screen.getByTestId('publish-keep-warning').textContent)
      .toMatch(/may raise an alert or post from the outlet.s account; .*cannot show which/)
  })
})

describe('re-reading the item when a dialog opens (M6)', () => {
  it('shows a notice, with the current headline, when the version changed (no local edits)', async () => {
    registerContentKindEditor('article', TestEditor)
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    contentMockControls.touchBehindBack(DRAFT_ID)
    click('action-publish')
    const notice = await screen.findByTestId('stale-item-notice')
    expect(notice.textContent).toMatch(/This item changed since you opened it/)
    expect(notice.textContent).toContain(serverItem(DRAFT_ID).headline)
    expect((screen.getByTestId('publish-dialog-confirm') as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByTestId('publish-dialog-confirm'))
    await waitFor(() => expect(serverStatus(DRAFT_ID)).toBe('published'))
  })

  it('says Publish no longer applies, and disables it, when someone already published the item', async () => {
    registerContentKindEditor('article', TestEditor)
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    await contentMock.publish(DRAFT_ID, null) // another controller
    click('action-publish')
    const notice = await screen.findByTestId('stale-item-notice')
    expect(notice.textContent).toMatch(/Publish is no longer available.*published/)
    expect((screen.getByTestId('publish-dialog-confirm') as HTMLButtonElement).disabled).toBe(true)
  })

  it('does the same for Retract when the item was already retracted', async () => {
    registerContentKindEditor('article', TestEditor)
    const published = firstWithStatus('published')
    await renderEditorView({ item: published })
    await contentMock.retract(published.id) // another controller
    click('action-retract')
    const notice = await screen.findByTestId('stale-item-notice')
    expect(notice.textContent).toMatch(/Retract is no longer available.*retracted/)
    fireEvent.change(screen.getByTestId('retract-confirm-input'), { target: { value: 'RETRACT' } })
    expect((screen.getByTestId('retract-dialog-confirm') as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows no notice when nothing changed', async () => {
    registerContentKindEditor('article', TestEditor)
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    click('action-publish')
    await screen.findByTestId('publish-dialog')
    expect(screen.queryByTestId('stale-item-notice')).toBeNull()
  })
})

describe('Overwrite says what really happens (L1)', () => {
  it('when the other person retracted: nothing is overwritten, edits kept until restored', async () => {
    registerContentKindEditor('article', TestEditor)
    const published = firstWithStatus('published')
    await renderEditorView({ item: published })
    typeHeadline('Held edit')
    await contentMock.retract(published.id) // another controller
    click('action-revise')
    fireEvent.click(await screen.findByTestId('revise-kind-silent_rewrite'))
    fireEvent.click(await screen.findByTestId('revise-dialog-confirm'))
    await screen.findByTestId('conflict-banner')
    click('conflict-overwrite')
    const dialog = await screen.findByTestId('overwrite-dialog')
    expect(dialog.textContent).toMatch(/Someone else retracted/)
    expect(dialog.textContent).toMatch(/Nothing is overwritten/)
    expect(dialog.textContent).toMatch(/cannot be saved until it is restored/)
  })

  it('when the other person published: nothing is overwritten, the edits are kept for a revise', async () => {
    registerContentKindEditor('article', TestEditor)
    const update = vi.spyOn(contentMock, 'update')
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    await contentMock.publish(DRAFT_ID, null) // another controller publishes behind our back
    typeHeadline('My edit')
    click('action-save')
    await screen.findByTestId('conflict-banner')
    click('conflict-overwrite')
    const dialog = await screen.findByTestId('overwrite-dialog')
    expect(dialog.textContent).toMatch(/Someone else published/)
    expect(dialog.textContent).toMatch(/Nothing is overwritten/)
    expect(dialog.textContent).toMatch(/pending revision/)
    expect(dialog.textContent).not.toContain(DRAFT_ID)
    update.mockClear()
    fireEvent.click(screen.getByTestId('overwrite-dialog-confirm'))
    await waitFor(() => expect(screen.queryByTestId('conflict-banner')).toBeNull())
    expect(update).not.toHaveBeenCalled()
    expect(screen.getByTestId('content-editor-view').getAttribute('data-mode')).toBe('revise')
    expect((screen.getByLabelText('Test headline') as HTMLInputElement).value).toBe('My edit')
  })

  it('when the other person only edited it: the overwrite text says their changes are lost', async () => {
    registerContentKindEditor('article', TestEditor)
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    contentMockControls.touchBehindBack(DRAFT_ID)
    typeHeadline('Mine')
    click('action-save')
    await screen.findByTestId('conflict-banner')
    click('conflict-overwrite')
    expect((await screen.findByTestId('overwrite-dialog')).textContent).toMatch(/Their changes are lost/)
  })
})

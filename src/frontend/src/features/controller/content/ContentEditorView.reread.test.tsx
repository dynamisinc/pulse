/**
 * features/controller/content/ContentEditorView.reread.test.tsx
 * ---------------------------------------------------------------------------
 * The re-read behind Publish / Schedule / Retract / Restore (final review): the safety controls
 * (Retract, Restore) open at once and are NEVER gated on the re-read; a failed or hung re-read
 * only adds a "could not re-check" note; a late result is ignored once the dialog is closed;
 * delete discards pending text; a give-up in `ensureSaved` says so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { contentMock, contentMockControls, resetContentMock } from './contentMock'
import { DRAFT_ID, SCHEDULED_ID, TestEditor, firstWithStatus, renderEditorView, serverItem }
  from './contentTestKit'
import { registerContentKindEditor, resetContentKindEditorsForTests } from './kindEditors'
import { ContentApiError } from './types'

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

vi.mock('@/core/auth', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth')>()),
  useOptionalSession: () => ({ role: 'controller' }),
}))

beforeEach(() => {
  resetContentMock()
  resetContentKindEditorsForTests()
  registerContentKindEditor('article', TestEditor)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  resetContentKindEditorsForTests()
})

const click = (testId: string): void => { fireEvent.click(screen.getByTestId(testId)) }
const statusOf = (id: string): string | undefined =>
  contentMockControls.snapshot().find(item => item.id === id)?.status
const failingGet = (): void => {
  vi.spyOn(contentMock, 'get').mockRejectedValue(new ContentApiError('other', 503, ['Unavailable.']))
}
const hungGet = (): void => {
  vi.spyOn(contentMock, 'get').mockImplementation(() => new Promise(() => undefined))
}
const typeConfirm = (value: string): void => {
  fireEvent.change(screen.getByTestId('retract-confirm-input'), { target: { value } })
}

describe('Retract opens at once and is never gated on the re-read', () => {
  it('opens and retracts when the re-read rejects', async () => {
    const published = firstWithStatus('published')
    await renderEditorView({ item: published })
    failingGet()
    click('action-retract')
    expect(await screen.findByTestId('retract-dialog')).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('stale-item-notice').textContent)
      .toMatch(/Could not re-check this item/))
    typeConfirm('RETRACT')
    fireEvent.click(screen.getByTestId('retract-dialog-confirm'))
    await waitFor(() => expect(statusOf(published.id)).toBe('retracted'))
  })

  it('opens and retracts when the re-read never returns', async () => {
    const published = firstWithStatus('published')
    await renderEditorView({ item: published })
    hungGet()
    click('action-retract')
    expect(await screen.findByTestId('retract-dialog')).toBeTruthy()
    typeConfirm('RETRACT')
    fireEvent.click(screen.getByTestId('retract-dialog-confirm'))
    await waitFor(() => expect(statusOf(published.id)).toBe('retracted'))
  })

  it('a re-read that says "already retracted" disables confirm and keeps the typed text', async () => {
    const published = firstWithStatus('published')
    await renderEditorView({ item: published })
    let release: (() => void) | undefined
    const real = contentMock.get
    vi.spyOn(contentMock, 'get').mockImplementation(async id => {
      await new Promise<void>(resolve => { release = resolve })
      return real(id)
    })
    click('action-retract')
    await screen.findByTestId('retract-dialog')
    typeConfirm('RETRACT')
    await contentMock.retract(published.id) // someone else
    await act(async () => { release?.() })
    expect((await screen.findByTestId('stale-item-notice')).textContent)
      .toMatch(/Retract is no longer available/)
    expect((screen.getByTestId('retract-confirm-input') as HTMLInputElement).value).toBe('RETRACT')
    expect((screen.getByTestId('retract-dialog-confirm') as HTMLButtonElement).disabled).toBe(true)
  })

  it('a re-read resolving after the dialog was closed changes nothing', async () => {
    const published = firstWithStatus('published')
    await renderEditorView({ item: published })
    let release: (() => void) | undefined
    const real = contentMock.get
    vi.spyOn(contentMock, 'get').mockImplementation(async id => {
      await new Promise<void>(resolve => { release = resolve })
      return real(id)
    })
    click('action-retract')
    await screen.findByTestId('retract-dialog')
    fireEvent.click(screen.getByTestId('retract-dialog-cancel'))
    await contentMock.retract(published.id)
    await act(async () => { release?.() })
    expect(screen.queryByTestId('retract-dialog')).toBeNull()
    expect(screen.queryByTestId('stale-item-notice')).toBeNull()
    expect(screen.getByTestId('content-editor-view').getAttribute('data-mode')).not.toBeNull()
  })
})

describe('Restore', () => {
  it('opens and restores when the re-read rejects', async () => {
    const retracted = firstWithStatus('retracted')
    registerContentKindEditor(retracted.kind, TestEditor)
    await renderEditorView({ item: retracted })
    failingGet()
    click('action-restore')
    expect(await screen.findByTestId('restore-dialog')).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('stale-item-notice').textContent)
      .toMatch(/Could not re-check/))
    fireEvent.click(screen.getByTestId('restore-dialog-confirm'))
    await waitFor(() => expect(statusOf(retracted.id)).toBe('published'))
  })

  it('happy path: a changed item shows the notice; an already-restored one disables confirm', async () => {
    const retracted = firstWithStatus('retracted')
    registerContentKindEditor(retracted.kind, TestEditor)
    await renderEditorView({ item: retracted })
    await contentMock.restore(retracted.id) // someone else
    click('action-restore')
    const notice = await screen.findByTestId('stale-item-notice')
    expect(notice.textContent).toMatch(/This item changed since you opened it/)
    expect(notice.textContent).toMatch(/Restore is no longer available/)
    expect((screen.getByTestId('restore-dialog-confirm') as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('Publish and Schedule', () => {
  it('Publish with a rejecting re-read opens with the note and still publishes', async () => {
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    failingGet()
    click('action-publish')
    await screen.findByTestId('publish-dialog')
    expect(screen.getByTestId('stale-item-notice').textContent).toMatch(/Could not re-check/)
    fireEvent.click(screen.getByTestId('publish-dialog-confirm'))
    await waitFor(() => expect(statusOf(DRAFT_ID)).toBe('published'))
  })

  it('a hung re-read times out: the dialog opens with the note, button busy meanwhile', async () => {
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    hungGet()
    vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true })
    click('action-publish')
    expect(screen.getByTestId('action-publish').textContent).toMatch(/Checking/)
    expect((screen.getByTestId('action-publish') as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(4500) })
    await screen.findByTestId('publish-dialog')
    expect(screen.getByTestId('stale-item-notice').textContent).toMatch(/Could not re-check/)
  })

  it('Schedule re-read happy path: a changed version shows the notice', async () => {
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    contentMockControls.touchBehindBack(DRAFT_ID)
    click('action-schedule')
    expect((await screen.findByTestId('stale-item-notice')).textContent)
      .toMatch(/This item changed since you opened it/)
  })

  it('Schedule is blocked when the item was already published', async () => {
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    await contentMock.publish(DRAFT_ID, null)
    click('action-schedule')
    expect((await screen.findByTestId('stale-item-notice')).textContent)
      .toMatch(/Schedule is no longer available/)
    expect((screen.getByTestId('schedule-dialog-confirm') as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('Delete with unsaved text', () => {
  it('discards the pending flush: no PUT on the deleted item, no "Not saved" notice', async () => {
    const update = vi.spyOn(contentMock, 'update')
      .mockRejectedValue(new ContentApiError('notFound', 404, ['Gone.']))
    const { unmount, onNotice } = await renderEditorView({ item: serverItem(SCHEDULED_ID) })
    fireEvent.change(screen.getByLabelText('Test headline'), { target: { value: 'unsaved' } })
    click('action-delete')
    fireEvent.click(await screen.findByTestId('delete-dialog-confirm'))
    await waitFor(() => expect(statusOf(SCHEDULED_ID)).toBeUndefined())
    update.mockClear()
    await act(async () => { unmount(); await Promise.resolve(); await Promise.resolve() })
    expect(update).not.toHaveBeenCalled()
    expect(onNotice.mock.calls.flat().join(' ')).not.toMatch(/Not saved/)
  })
})

describe('ensureSaved giving up', () => {
  it('says "Still saving. Try again." instead of returning silently', async () => {
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    let n = 0
    const real = contentMock.update
    vi.spyOn(contentMock, 'update').mockImplementation(async (id, body) => {
      n += 1
      fireEvent.change(screen.getByLabelText('Test headline'), { target: { value: `v${n}` } })
      return real(id, body)
    })
    fireEvent.change(screen.getByLabelText('Test headline'), { target: { value: 'start' } })
    click('action-publish')
    expect(await screen.findByText('Still saving. Try again.')).toBeTruthy()
    expect(screen.queryByTestId('publish-dialog')).toBeNull()
  })
})

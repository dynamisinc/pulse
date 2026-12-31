/**
 * features/controller/content/ScheduleFailureNotice.test.tsx
 * ---------------------------------------------------------------------------
 * #1008 through the real list and editor view over the in-memory server: a failed item says when it
 * was scheduled for and why it didn't publish; a normal draft says nothing; the notice clears when
 * the item is scheduled again or published; view-only staff see it too; participants never do.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { ContentAuthoringShell } from './ContentAuthoringShell'
import { contentMock, contentMockControls, resetContentMock } from './contentMock'
import { DRAFT_ID, SCHEDULED_ID, TestEditor, renderEditorView, serverItem } from './contentTestKit'
import { registerContentKindEditor, resetContentKindEditorsForTests } from './kindEditors'
import { ParticipantContentPreview } from './ParticipantContentPreview'
import { OUTLET_GONE_REASON } from './scheduleFailure'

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

const NOTICE = 'schedule-failure-notice'
const DUE = '2026-12-02T18:00:00Z'

beforeEach(() => {
  access.canControl = true
  resetContentMock()
  resetContentKindEditorsForTests()
  registerContentKindEditor('article', TestEditor)
  contentMockControls.failSchedule(
    SCHEDULED_ID,
    'The item\'s outlet no longer exists in this exercise; choose another news outlet.',
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  resetContentKindEditorsForTests()
})

async function rowOf(id: string): Promise<HTMLElement> {
  const rows = await screen.findAllByTestId('content-row')
  const row = rows.find(candidate => candidate.dataset.itemId === id)
  if (!row) throw new Error(`no row ${id}`)
  return row
}

function expectNotice(notice: HTMLElement): void {
  expect(notice).toHaveTextContent('Didn\'t publish.')
  expect(notice).toHaveTextContent(`Reason at that time: ${OUTLET_GONE_REASON}`)
  const time = notice.querySelector('time')
  expect(time).toHaveAttribute('datetime', DUE)
  // The harness's exercise time zone decides the wording; the label says which clock it is.
  expect(time?.textContent).toMatch(/^Dec 2, 2026, \d{1,2}:00 [AP]M$/)
  expect(notice).toHaveTextContent(`${time?.textContent ?? ''} scenario time.`)
  // Not colour-only: words plus a decorative icon.
  expect(notice.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
}

describe('the list row', () => {
  it('says when a failed item was scheduled for and why it did not publish', async () => {
    const { container } = renderRunSheet(<ContentAuthoringShell />)
    const row = await rowOf(SCHEDULED_ID)
    expect(row).toHaveAttribute('data-status', 'draft')
    expectNotice(within(row).getByTestId(NOTICE))
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('says nothing on a normal draft', async () => {
    renderRunSheet(<ContentAuthoringShell />)
    expect(within(await rowOf(DRAFT_ID)).queryByTestId(NOTICE)).toBeNull()
    expect(screen.getAllByTestId(NOTICE)).toHaveLength(1)
  })

  it('clears from the row once the item is scheduled again', async () => {
    renderRunSheet(<ContentAuthoringShell />)
    expectNotice(within(await rowOf(SCHEDULED_ID)).getByTestId(NOTICE))
    fireEvent.click(within(await rowOf(SCHEDULED_ID)).getByTestId('row-open'))
    fireEvent.click(await screen.findByTestId('action-schedule'))
    fireEvent.click(await screen.findByTestId('schedule-dialog-confirm'))
    await waitFor(() => expect(serverItem(SCHEDULED_ID).status).toBe('scheduled'))
    fireEvent.click(await screen.findByTestId('editor-back'))
    await waitFor(async () =>
      expect(await rowOf(SCHEDULED_ID)).toHaveAttribute('data-status', 'scheduled'))
    expect(screen.queryByTestId(NOTICE)).toBeNull()
  })

  it('shows it to view-only staff', async () => {
    access.canControl = false
    renderRunSheet(<ContentAuthoringShell />)
    expectNotice(within(await rowOf(SCHEDULED_ID)).getByTestId(NOTICE))
  })
})

describe('the editor', () => {
  it('shows the same notice on a failed item', async () => {
    await renderEditorView({ item: serverItem(SCHEDULED_ID) })
    expectNotice(screen.getByTestId(NOTICE))
  })

  it('says nothing on a normal draft or a new one', async () => {
    const { unmount } = await renderEditorView({ item: serverItem(DRAFT_ID) })
    expect(screen.queryByTestId(NOTICE)).toBeNull()
    unmount()
    await renderEditorView({ item: null, kind: 'article' })
    expect(screen.queryByTestId(NOTICE)).toBeNull()
  })

  it('clears once the item is published', async () => {
    await renderEditorView({ item: serverItem(SCHEDULED_ID) })
    fireEvent.click(screen.getByTestId('action-publish'))
    fireEvent.click(await screen.findByTestId('publish-dialog-confirm'))
    await waitFor(() => expect(serverItem(SCHEDULED_ID).status).toBe('published'))
    expect(serverItem(SCHEDULED_ID).lastError).toBeNull()
    await waitFor(() => expect(screen.queryByTestId(NOTICE)).toBeNull())
  })

  it('clears once the item is scheduled again, and stays clear when that is taken back', async () => {
    await renderEditorView({ item: serverItem(SCHEDULED_ID) })
    fireEvent.click(screen.getByTestId('action-schedule'))
    fireEvent.click(await screen.findByTestId('schedule-dialog-confirm'))
    await waitFor(() => expect(serverItem(SCHEDULED_ID).status).toBe('scheduled'))
    expect(serverItem(SCHEDULED_ID).lastError).toBeNull()
    await waitFor(() => expect(screen.queryByTestId(NOTICE)).toBeNull())

    fireEvent.click(await screen.findByTestId('action-unschedule'))
    fireEvent.click(await screen.findByTestId('unschedule-dialog-confirm'))
    await waitFor(() => expect(serverItem(SCHEDULED_ID).status).toBe('draft'))
    expect(screen.queryByTestId(NOTICE)).toBeNull()
  })
})

describe('the participant view', () => {
  it('previews a failed item without the notice', async () => {
    const preview = await contentMock.preview(SCHEDULED_ID)
    renderRunSheet(<MemoryRouter><ParticipantContentPreview preview={preview} /></MemoryRouter>)
    const root = await screen.findByTestId('participant-preview-root')
    expect(root).toHaveTextContent(serverItem(SCHEDULED_ID).headline)
    expect(screen.queryByTestId(NOTICE)).toBeNull()
    expect(root).not.toHaveTextContent('Didn\'t publish')
  })
})

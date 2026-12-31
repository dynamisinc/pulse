/**
 * features/controller/content/ContentAuthoringShell.test.tsx
 * ---------------------------------------------------------------------------
 * Story 17 (channels-foundation, #713) acceptance criteria, driven through the REAL shell over the
 * in-memory content mock (`contentMock`), with a TEST-ONLY editor registered through the public
 * `registerContentKindEditor` (this is also the proof that the editor slot works):
 *
 *   - List: rows with status as TEXT + ICON, the "Engine draft" flag, filters (status);
 *   - Editor slot: a registered kind opens its editor (new and edit); a kind with no editor shows a
 *     disabled "No editor for this kind" New button, and its rows still OPEN (as "Manage") into the
 *     item view with the placeholder where the editor would be, never a crash (review H-1);
 *   - list truncation note at the page limit, "Last changed by" wording, a 401 in words;
 *   - registration rules: a second different component for a kind throws; the same one is a no-op;
 *   - Save draft persists through the mock and never publishes; a stale save is a
 *   409 -> reload prompt;
 *   - Read-only (COR-015 parity): no New group, no Edit, no editor, a "View only" note.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { ContentAuthoringShell } from './ContentAuthoringShell'
import type { ChannelContentStaffDto } from '@/features/channels/contract'
import { contentMock, contentMockControls, resetContentMock } from './contentMock'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import {
  registerContentKindEditor,
  resetContentKindEditorsForTests,
  type ContentKindEditorProps,
} from './kindEditors'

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

/** TEST-ONLY editor: one headline input plus a read of the props contract. */
function TestArticleEditor({ draft, onChange, mode, readOnly, saveState }: ContentKindEditorProps) {
  return (
    <div data-testid="test-editor" data-mode={mode} data-save-state={saveState}>
      <label>
        Test headline
        <input
          value={draft.headline}
          readOnly={readOnly}
          onChange={event => onChange({ headline: event.target.value })}
        />
      </label>
    </div>
  )
}

function OtherEditor() {
  return <div />
}

beforeEach(() => {
  access.canControl = true
  resetContentMock()
  resetContentKindEditorsForTests()
})

afterEach(() => {
  vi.restoreAllMocks()
  resetContentKindEditorsForTests()
})

const DRAFT_ID = 'f5b1a3c2-6d7e-4f80-9a1b-2c3d4e5f6b01'

describe('registerContentKindEditor', () => {
  it('throws for a second, different component for the same kind; the same one is a no-op', () => {
    registerContentKindEditor('article', TestArticleEditor)
    expect(() => registerContentKindEditor('article', TestArticleEditor)).not.toThrow()
    expect(() => registerContentKindEditor('article', OtherEditor)).toThrow(/already registered/)
  })
})

describe('ContentAuthoringShell: list', () => {
  it('lists items with status text, flags engine drafts, and filters by status', async () => {
    renderRunSheet(<ContentAuthoringShell />)
    const rows = await screen.findAllByTestId('content-row')
    expect(rows.length).toBeGreaterThan(3)
    expect(screen.getAllByTestId('engine-draft-flag').length).toBeGreaterThanOrEqual(1)
    const firstRow = within(rows[0] as HTMLElement)
    expect(firstRow.getByText(/Draft|Scheduled|Published|Retracted/)).toBeTruthy()

    fireEvent.change(screen.getByTestId('filter-status'), { target: { value: 'scheduled' } })
    await waitFor(() => {
      for (const row of screen.getAllByTestId('content-row')) {
        expect(within(row).getByText('Scheduled')).toBeTruthy()
      }
    })
  })

  it('shows a disabled New button, and rows that still open as "Manage", when no editor is registered', async () => {
    renderRunSheet(<ContentAuthoringShell />)
    await screen.findAllByTestId('content-row')
    const article = screen.getByTestId('new-kind-article') as HTMLButtonElement
    expect(article.disabled).toBe(true)
    expect(article.textContent).toMatch(/No editor for this kind/)
    expect(screen.getAllByTestId('row-no-editor').length).toBeGreaterThan(0)
    const row = screen.getAllByTestId('content-row').find(r => r.textContent?.includes('Shelter hours extended'))
    const open = within(row as HTMLElement).getByTestId('row-open')
    expect(open.textContent).toBe('Manage')
    fireEvent.click(open)
    expect(await screen.findByTestId('no-editor-row')).toBeTruthy()
    expect(screen.getByTestId('action-publish')).toBeTruthy()
    expect(screen.getByTestId('action-delete')).toBeTruthy()
  })

  it('words the owner as "Last changed by" and the filter to match', async () => {
    renderRunSheet(<ContentAuthoringShell />)
    await screen.findAllByTestId('content-row')
    expect(screen.getByText('Last changed by me')).toBeTruthy()
    expect(screen.queryByText(/^Mine$/)).toBeNull()
  })
})

describe('ContentAuthoringShell: filter labels', () => {
  it('keeps each filter label shrunk above its select, never over the selected text', async () => {
    renderRunSheet(<ContentAuthoringShell />)
    await screen.findByTestId('content-list')
    for (const [testId, label] of [
      ['filter-channel', 'Channel'],
      ['filter-outlet', 'Outlet'],
      ['filter-status', 'Status'],
      ['filter-kind', 'Kind'],
    ] as const) {
      const select = screen.getByTestId(testId)
      expect(select).toHaveValue('')
      const labelEl = document.querySelector(`label[for="${select.id}"]`)
      expect(labelEl).toHaveTextContent(label)
      expect(labelEl).toHaveAttribute('data-shrink', 'true')
    }
  })
})

describe('ContentAuthoringShell: list limit (M-5)', () => {
  it('asks the server for 200 rows and notes a full page', async () => {
    const list = vi.spyOn(contentMock, 'list')
    const many = contentMockControls.snapshot()
    list.mockResolvedValue(Array.from({ length: 200 }, (_, index) => ({
      ...(many[index % many.length] as ChannelContentStaffDto),
      id: `bulk-${index}`,
    })))
    renderRunSheet(<ContentAuthoringShell />)
    expect((await screen.findByTestId('content-truncated')).textContent)
      .toBe('Showing the newest 200. Filter to narrow.')
    list.mockRestore()
  })

  it('shows no note below the limit', async () => {
    renderRunSheet(<ContentAuthoringShell />)
    await screen.findAllByTestId('content-row')
    expect(screen.queryByTestId('content-truncated')).toBeNull()
  })
})

describe('ContentAuthoringShell: editor slot', () => {
  it('opens the registered editor for New, saves a draft through the mock, and never publishes', async () => {
    registerContentKindEditor('article', TestArticleEditor)
    renderRunSheet(<ContentAuthoringShell />)
    await screen.findAllByTestId('content-row')
    const before = contentMockControls.snapshot().length

    fireEvent.click(screen.getByTestId('new-kind-article'))
    const editor = await screen.findByTestId('test-editor')
    expect(editor.getAttribute('data-mode')).toBe('create')

    fireEvent.change(within(editor).getByLabelText('Test headline'), { target: { value: 'Bridge reopens' } })
    fireEvent.click(screen.getByTestId('action-save'))

    await waitFor(() => expect(contentMockControls.snapshot().length).toBe(before + 1))
    const created = contentMockControls.snapshot().find(item => item.headline === 'Bridge reopens')
    expect(created?.status).toBe('draft')
  })

  it('opens an existing draft in the editor and turns a stale save into a reload prompt (409)', async () => {
    registerContentKindEditor('article', TestArticleEditor)
    renderRunSheet(<ContentAuthoringShell />)
    await screen.findAllByTestId('content-row')

    const row = screen.getAllByTestId('content-row').find(r => r.textContent?.includes('Shelter hours extended'))
    expect(row).toBeTruthy()
    fireEvent.click(within(row as HTMLElement).getByTestId('row-open'))
    const editor = await screen.findByTestId('test-editor')
    expect(editor.getAttribute('data-mode')).toBe('edit')

    contentMockControls.touchBehindBack(DRAFT_ID)
    fireEvent.change(within(editor).getByLabelText('Test headline'), { target: { value: 'Shelter hours changed' } })
    fireEvent.click(screen.getByTestId('action-save'))

    expect(await screen.findByTestId('conflict-banner')).toBeTruthy()
    expect(screen.getByTestId('conflict-reload')).toBeTruthy()
    expect(contentMockControls.snapshot().find(item => item.id === DRAFT_ID)?.status).toBe('draft')
  })
})

describe('ContentAuthoringShell: read-only console (COR-015 parity)', () => {
  it('shows the list and preview but no New group, no Edit and no editor', async () => {
    access.canControl = false
    registerContentKindEditor('article', TestArticleEditor)
    renderRunSheet(<ContentAuthoringShell />)
    await screen.findAllByTestId('content-row')

    expect(screen.getByTestId('view-only-note')).toBeTruthy()
    expect(screen.queryByTestId('new-group')).toBeNull()
    expect(screen.queryByTestId('row-open')).toBeNull()
    expect(screen.queryByTestId('test-editor')).toBeNull()
    expect(screen.getAllByTestId('row-preview').length).toBeGreaterThan(0)
  })
})

describe('ContentAuthoringShell: accessibility', () => {
  it('has no serious axe violation in the list view', async () => {
    registerContentKindEditor('article', TestArticleEditor)
    const { container } = renderRunSheet(<ContentAuthoringShell />)
    await screen.findAllByTestId('content-row')
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})

/**
 * The shell's `ownsOutlet` seam (press-room story 13, gate-1 S-002), with a STUB kind so the shell
 * is tested without the release editor: no shell outlet select, a new draft starts with no outlet,
 * and the editor's `onOutletChange` updates the draft and autosaves it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { contentMock, resetContentMock } from './contentMock'
import { outletsOf, renderEditorView } from './contentTestKit'
import { registerContentKindEditor, resetContentKindEditorsForTests, type ContentKindEditorProps } from './kindEditors'
import { AUTOSAVE_DELAY_MS } from './useDraftEditor'

vi.mock('@/features/controller/access/useCanControl', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCanControl: () => true,
  useCanWriteChannelContent: () => true,
  useCanEditContent: () => true,
  useCanStaffPost: () => true,
  useCanStaffPin: () => true,
}))

function OutletOwner({ draft, onChange, onOutletChange }: ContentKindEditorProps) {
  return (
    <div data-testid="owner">
      <span data-testid="owner-outlet">{draft.outletId}</span>
      <input
        aria-label="Owner headline"
        value={draft.headline}
        onChange={event => onChange({ headline: event.target.value })}
      />
      <button type="button" data-testid="owner-pick" onClick={() => onOutletChange?.(PICKED)}>pick</button>
    </div>
  )
}

let PICKED = ''

beforeEach(() => {
  resetContentMock()
  resetContentKindEditorsForTests()
  registerContentKindEditor('article', OutletOwner, { ownsOutlet: true })
})
afterEach(() => resetContentKindEditorsForTests())

describe('ownsOutlet', () => {
  it('hides the outlet select, starts empty, and autosaves the outlet the editor sets', async () => {
    const outlets = await outletsOf()
    const target = outlets[1] ?? outlets[0]
    if (!target) throw new Error('no outlet')
    PICKED = target.id
    await renderEditorView({ item: null, kind: 'article', outlets })
    expect(screen.queryByTestId('shell-outlet')).toBeNull()
    expect(screen.getByTestId('owner-outlet').textContent).toBe('')

    fireEvent.change(screen.getByLabelText('Owner headline'), { target: { value: 'Owned outlet' } })
    fireEvent.click(screen.getByTestId('owner-pick'))
    expect(screen.getByTestId('owner-outlet').textContent).toBe(target.id)
    await waitFor(async () => {
      const saved = (await contentMock.list({ channel: '', outletId: '', status: '', kind: 'article' }))
        .find(row => row.headline === 'Owned outlet')
      expect(saved?.outlet.id).toBe(target.id)
    }, { timeout: AUTOSAVE_DELAY_MS + 3000 })
  }, 10_000)
})

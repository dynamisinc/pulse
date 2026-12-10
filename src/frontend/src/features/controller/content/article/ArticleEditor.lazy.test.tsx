/**
 * features/controller/content/article/ArticleEditor.lazy.test.tsx
 * ---------------------------------------------------------------------------
 * The registered `ArticleEditor` is a thin lazy boundary (Tiptap / ProseMirror load in a separate
 * chunk, see `ArticleEditor.tsx`). This file is separate so it sees the FIRST render, which
 * suspends: an accessible "Loading editor" status stands in until the form arrives.
 */
import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { renderRunSheet } from '../../runSheet/runSheetTestHarness'
import { ArticleEditor } from './ArticleEditor'
import { articleDraft, newsOutlet } from './articleTestKit'

vi.mock('@/features/controller/access/useCanControl', () => ({
  useCanControl: () => true,
  useCanEditContent: () => true,
  useCanStaffPost: () => true,
  useCanStaffPin: () => true,
}))

describe('lazy boundary', () => {
  it('shows a Loading editor status first, then the form', async () => {
    const outlet = await newsOutlet()
    renderRunSheet(
      <ArticleEditor
        kind="article"
        mode="edit"
        draft={articleDraft(outlet)}
        item={null}
        outlet={outlet}
        draftEpoch={0}
        onChange={() => undefined}
        onPayloadChange={() => undefined}
        onSave={() => Promise.resolve()}
        saveState="idle"
        validation={{ messages: [] }}
        readOnly={false}
        ownsDeliveryOptions={false}
      />,
    )
    const loading = await screen.findByRole('status')
    expect(loading.textContent).toBe('Loading editor')
    expect(await screen.findByTestId('article-editor')).toBeTruthy()
    expect(screen.queryByTestId('article-editor-loading')).toBeNull()
  })
})

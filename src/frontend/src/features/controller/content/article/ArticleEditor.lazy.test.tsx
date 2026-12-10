/**
 * features/controller/content/article/ArticleEditor.lazy.test.tsx
 * ---------------------------------------------------------------------------
 * The registered `ArticleEditor` is a thin lazy boundary (Tiptap / ProseMirror load in a separate
 * chunk, see `ArticleEditor.tsx`). This file is separate so it sees the FIRST render, which
 * suspends: an accessible "Loading editor" status stands in until the form arrives.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { ArticleEditor } from './ArticleEditor'
import { articleFormLoader, resetLazyFormsForTests } from './articleFormLoader'
import { articleDraft, newsOutlet, renderArticle } from './articleTestKit'

vi.mock('@/features/controller/access/useCanControl', () => ({
  useCanControl: () => true,
  useCanEditContent: () => true,
  useCanStaffPost: () => true,
  useCanStaffPin: () => true,
}))

async function mountEditor() {
  const outlet = await newsOutlet()
  return renderArticle(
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
}

describe('lazy boundary', () => {
  beforeEach(() => { resetLazyFormsForTests() })

  it('shows a Loading editor status first, then the form', async () => {
    const outlet = await newsOutlet()
    renderArticle(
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

  it('a failed chunk load shows a message and Retry, which re-imports and then opens the form', async () => {
    const real = articleFormLoader.load
    const failing = vi.fn(() => Promise.reject(new Error('Failed to fetch dynamically imported module')))
    articleFormLoader.load = failing
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await mountEditor()
      const alert = await screen.findByTestId('article-editor-load-failed')
      expect(alert.textContent).toContain('Could not load the editor.')
      expect(alert.getAttribute('role')).toBe('alert')
      expect(alert.querySelector('svg')).not.toBeNull()
      expect(screen.queryByTestId('article-editor')).toBeNull()

      // The network comes back: Retry must re-run the import, not reuse the rejected lazy.
      articleFormLoader.load = real
      fireEvent.click(screen.getByTestId('article-editor-retry'))
      expect(await screen.findByTestId('article-editor')).toBeTruthy()
      expect(screen.queryByTestId('article-editor-load-failed')).toBeNull()
      expect(failing).toHaveBeenCalled()
    } finally {
      articleFormLoader.load = real
      errors.mockRestore()
    }
  })
})

/**
 * features/controller/content/article/ArticleEditor.lazy.test.tsx
 * ---------------------------------------------------------------------------
 * The registered `ArticleEditor` is a thin lazy boundary (Tiptap / ProseMirror load in a separate
 * chunk, see `ArticleEditor.tsx`). This file is separate so it sees the FIRST render, which
 * suspends: an accessible "Loading editor" status stands in until the form arrives.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { ArticleEditor } from './ArticleEditor'
import { articleFormLoader, resetLazyFormsForTests } from './articleFormLoader'
import { ContentEditorBoundary } from '../ContentEditorBoundary'
import { RELOAD_HINT } from './ArticleEditor'
import { articleDraft, newsOutlet, renderArticle } from './articleTestKit'

vi.mock('@/features/controller/access/useCanControl', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCanControl: () => true,
  useCanWriteChannelContent: () => true,
  useCanEditContent: () => true,
  useCanStaffPost: () => true,
  useCanStaffPin: () => true,
}))

async function mountEditor(wrapInShellBoundary = false) {
  const outlet = await newsOutlet()
  const editor = (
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
    />
  )
  return renderArticle(
    wrapInShellBoundary ? <ContentEditorBoundary resetKey="x">{editor}</ContentEditorBoundary> : editor,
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

  it('never keeps a rejected lazy: after a failure, a FRESH mount opens with no Retry click', async () => {
    const real = articleFormLoader.load
    articleFormLoader.load = vi.fn(() => Promise.reject(new Error('offline')))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const first = await mountEditor()
      await screen.findByTestId('article-editor-load-failed')
      first.unmount()

      articleFormLoader.load = real
      await mountEditor()
      expect(await screen.findByTestId('article-editor')).toBeTruthy()
      expect(screen.queryByTestId('article-editor-load-failed')).toBeNull()
    } finally {
      articleFormLoader.load = real
      errors.mockRestore()
    }
  })

  it('a second failed Retry tells the controller to reload the page', async () => {
    const real = articleFormLoader.load
    articleFormLoader.load = vi.fn(() => Promise.reject(new Error('offline')))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await mountEditor()
      await screen.findByTestId('article-editor-load-failed')
      expect(screen.queryByTestId('article-editor-reload')).toBeNull()
      for (let retry = 1; retry <= 2; retry += 1) {
        fireEvent.click(screen.getByTestId('article-editor-retry'))
        await waitFor(() => expect(screen.getByTestId('article-editor-load-failed')).toBeTruthy())
        await waitFor(() => expect(articleFormLoader.load).toHaveBeenCalledTimes(retry + 1))
      }
      expect(screen.getByTestId('article-editor-reload').textContent).toBe(RELOAD_HINT)
    } finally {
      articleFormLoader.load = real
      errors.mockRestore()
    }
  })

  it('focus: the failure message takes focus; after Retry focus is on the loading status, not <body>', async () => {
    const real = articleFormLoader.load
    articleFormLoader.load = vi.fn(() => Promise.reject(new Error('offline')))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await mountEditor()
      const alert = await screen.findByTestId('article-editor-load-failed')
      await waitFor(() => expect(document.activeElement).toBe(alert))
      expect(alert.getAttribute('role')).toBe('alert')
      expect(alert.tabIndex).toBe(-1)

      let release: () => void = () => undefined
      articleFormLoader.load = () => new Promise(resolve => {
        release = () => { void real().then(resolve) }
      })
      fireEvent.click(screen.getByTestId('article-editor-retry'))
      const loading = await screen.findByTestId('article-editor-loading')
      expect(document.activeElement).toBe(loading)
      release()
      await screen.findByTestId('article-editor')
      await waitFor(() => expect(document.activeElement)
        .toBe(screen.getByTestId('article-editor-region')))
    } finally {
      articleFormLoader.load = real
      errors.mockRestore()
    }
  })

  it('an error thrown by the form itself (not a load failure) reaches the shell boundary, unshown', async () => {
    const real = articleFormLoader.load
    function Broken(): never { throw new Error('secret internal detail 42') }
    articleFormLoader.load = () => Promise.resolve({ default: Broken })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await mountEditor(true)
      const failed = await screen.findByTestId('editor-failed')
      expect(failed.textContent).not.toContain('secret internal detail')
      expect(screen.queryByTestId('article-editor-load-failed')).toBeNull()
    } finally {
      articleFormLoader.load = real
      errors.mockRestore()
    }
  })
})

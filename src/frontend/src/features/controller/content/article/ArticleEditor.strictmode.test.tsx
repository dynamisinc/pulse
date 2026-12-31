/**
 * features/controller/content/article/ArticleEditor.strictmode.test.tsx
 * ---------------------------------------------------------------------------
 * `main.tsx` mounts the app in `<StrictMode>`. Opening an article for the FIRST time (the lazy
 * chunk
 * has just arrived) once crashed the editor: StrictMode ran the body editor's effects twice, one
 * pass
 * on a Tiptap editor that had already been destroyed (`TypeError: Cannot read properties of null
 * (reading 'cached')`), and the uncontained throw sent the controller to /login. The crash only
 * shows
 * on a COLD first mount, so each test here is a file-first or lazy-reset mount.
 */
import { StrictMode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { renderRunSheet } from '../../runSheet/runSheetTestHarness'
import { ContentEditorView } from '../ContentEditorView'
import { AUTOSAVE_DELAY_MS } from '../useDraftEditor'
import { contentMock, resetContentMock } from '../contentMock'
import { DRAFT_ID, outletsOf, serverItem } from '../contentTestKit'
import '../editors'
import { ArticleHost, articleDraft, editorOf, newsOutlet, renderArticle } from './articleTestKit'
import { resetLazyFormsForTests } from './articleFormLoader'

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
  resetLazyFormsForTests()
})

describe('StrictMode (main.tsx mounts the app in it)', () => {
  it('opens an existing article: editor renders, no error, no change reported', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const spy = vi.fn()
    try {
      const outlet = await newsOutlet()
      renderArticle(
        <ArticleHost
          outlet={outlet}
          initial={articleDraft(outlet, { bodyHtml: '<p>hello <b>world</b></p>' })}
          onChangeSpy={spy}
        />,
      )
      const editor = await editorOf()
      await new Promise(resolve => setTimeout(resolve, 30))
      expect(screen.getByTestId('article-body-editable').textContent).toBe('hello world')
      expect(editor.isDestroyed).toBe(false)
      expect(spy).not.toHaveBeenCalled()
      expect(errors.mock.calls.filter(call => call[0] instanceof Error
        && /cached|destroyed/.test(call[0].message))).toEqual([])
    } finally {
      errors.mockRestore()
    }
  })

  it('in the real shell: renders, nothing fails, the draft stays clean and unsaved', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const update = vi.spyOn(contentMock, 'update')
    try {
      renderRunSheet(
        <StrictMode>
          <ContentEditorView
            kind="article"
            initialItem={serverItem(DRAFT_ID)}
            outlets={await outletsOf()}
            canControl
            onBack={() => undefined}
            onNotice={() => undefined}
          />
        </StrictMode>,
      )
      expect((await editorOf()).isDestroyed).toBe(false)
      expect(screen.queryByTestId('editor-failed')).toBeNull()
      await new Promise(resolve => setTimeout(resolve, AUTOSAVE_DELAY_MS + 300))
      expect(screen.getByTestId('save-status').getAttribute('data-state')).not.toBe('dirty')
      expect(update).not.toHaveBeenCalled()
    } finally {
      errors.mockRestore()
      update.mockRestore()
    }
  }, 15000)
})

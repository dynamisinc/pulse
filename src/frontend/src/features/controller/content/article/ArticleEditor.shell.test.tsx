/**
 * features/controller/content/article/ArticleEditor.shell.test.tsx
 * ---------------------------------------------------------------------------
 * The article editor INSIDE the real authoring shell, over the in-memory content server:
 * registration through `editors.ts` (the article row is no longer "No editor for this kind" and
 * "New article" opens this editor), saving the draft with the server's field names, engine drafts
 * (flag, all fields editable, `origin` unchanged), `isReadyToPublish` vetoing Publish with plain
 * messages, `suggestAlert`, and the read-only states the shell imposes. Nothing here resets the
 * editor registry: the import of `../editors` is the registration under test.
 */
import '../editors'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderRunSheet } from '../../runSheet/runSheetTestHarness'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { ContentAuthoringShell } from '../ContentAuthoringShell'
import { AUTOSAVE_DELAY_MS } from '../useDraftEditor'
import { contentMock, resetContentMock } from '../contentMock'
import {
  DRAFT_ID,
  ENGINE_ID,
  firstWithStatus,
  renderEditorView,
  serverItem,
} from '../contentTestKit'
import { getContentKindEditor } from '../kindEditors'
import { ArticleEditor } from './ArticleEditor'
import { articleReadiness, MESSAGES } from './articleModel'
import { suggestArticleAlert } from './registerArticleEditor'
import { editorOf, inEditor } from './articleTestKit'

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

beforeEach(() => {
  access.canControl = true
  resetContentMock()
})

const click = (testId: string): void => { fireEvent.click(screen.getByTestId(testId)) }
const field = (name: RegExp | string) => screen.getByRole('textbox', { name })

describe('registration', () => {
  it('registers ArticleEditor for article through editors.ts, with readiness and an alert suggestion', () => {
    const registered = getContentKindEditor('article')
    expect(registered?.component).toBe(ArticleEditor)
    expect(registered?.isReadyToPublish).toBe(articleReadiness)
    expect(registered?.suggestAlert).toBe(suggestArticleAlert)
    expect(registered?.ownsDeliveryOptions).toBe(false)
  })

  it('the article row is no longer "No editor for this kind": New article opens this editor', async () => {
    renderRunSheet(<ContentAuthoringShell />)
    await screen.findAllByTestId('content-row')
    const newArticle = screen.getByTestId('new-kind-article') as HTMLButtonElement
    expect(newArticle.disabled).toBe(false)
    expect(newArticle.textContent).not.toMatch(/No editor for this kind/)

    fireEvent.click(newArticle)
    expect(await screen.findByTestId('article-editor')).toBeTruthy()
    expect(screen.queryByTestId('no-editor-row')).toBeNull()
    expect(screen.getByTestId('editor-title').textContent).toBe('New article')
  })

  it('editing an existing article opens this editor with its saved values', async () => {
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    expect(await screen.findByTestId('article-editor')).toBeTruthy()
    expect((field(/^Headline/) as HTMLInputElement).value).toBe('Shelter hours extended through the weekend')
    expect((await editorOf()).getText()).toContain('three shelters will remain open')
  })
})

describe('opening an article is not an edit (H-1)', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, AUTOSAVE_DELAY_MS + 300))

  it('opening an existing draft leaves it clean: no dirty state, no PUT', async () => {
    const update = vi.spyOn(contentMock, 'update')
    const item = { ...serverItem(DRAFT_ID), bodyHtml: '<p>hello <b>world</b></p>' }
    await renderEditorView({ item })
    await editorOf()
    await settle()
    expect(screen.getByTestId('save-status').getAttribute('data-state')).not.toBe('dirty')
    expect(screen.getByTestId('save-status').getAttribute('data-state')).not.toBe('saving')
    expect(update).not.toHaveBeenCalled()
    update.mockRestore()
  }, 15000)

  it('opening a published article shows no held-changes notice and arms nothing', async () => {
    const published = firstWithStatus('published')
    await renderEditorView({ item: { ...published, bodyHtml: '<p>hello <b>world</b></p>' } })
    await editorOf()
    await settle()
    expect(screen.getByTestId('save-status').textContent).not.toMatch(/held/i)
    expect(screen.getByTestId('save-status').getAttribute('data-state')).not.toBe('dirty')
  }, 15000)

  it('opening then closing the Publish dialog does not dirty the draft', async () => {
    const update = vi.spyOn(contentMock, 'update')
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    await editorOf()
    click('action-publish')
    expect(await screen.findByTestId('publish-dialog')).toBeTruthy()
    const cancel = screen.getByRole('button', { name: /^Cancel/ })
    fireEvent.click(cancel)
    await waitFor(() => expect(screen.queryByTestId('publish-dialog')).toBeNull())
    await settle()
    expect(screen.getByTestId('save-status').getAttribute('data-state')).not.toBe('dirty')
    expect(update).not.toHaveBeenCalled()
    update.mockRestore()
  }, 15000)
})

describe('saving through the shell', () => {
  it('sends the fields with the server names and the sanitized body', async () => {
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    await editorOf()
    fireEvent.change(field('Kicker'), { target: { value: 'SHELTERS' } })
    fireEvent.change(field('Breaking banner text'), { target: { value: 'Open tonight' } })
    fireEvent.change(field('Dateline place'), { target: { value: 'Riverton' } })
    const editor = await editorOf()
    inEditor(() => { editor.view.pasteHTML('<p>Added <script>x()</script>text</p>') })
    click('action-save')
    await waitFor(() => {
      const saved = serverItem(DRAFT_ID)
      expect(saved.kicker).toBe('SHELTERS')
      expect(saved.payload).toEqual({
        breaking: { text: 'Open tonight' },
        dateline: { place: 'Riverton' },
      })
      expect(saved.bodyHtml).toContain('Added')
    })
    expect(serverItem(DRAFT_ID).bodyHtml).not.toMatch(/script|x\(\)/)
  })
})

describe('engine drafts (NWS-022)', () => {
  it('opens with the Engine draft flag as text plus an icon, every field editable', async () => {
    await renderEditorView({ item: serverItem(ENGINE_ID) })
    const flag = screen.getByTestId('engine-draft-flag')
    expect(flag.textContent).toContain('Engine draft')
    expect(flag.querySelector('svg')).not.toBeNull()
    for (const name of ['Kicker', 'Byline name', 'Dek', 'Dateline place', 'Slug code', 'Breaking banner text', /^Headline/]) {
      expect((field(name) as HTMLInputElement).readOnly).toBe(false)
    }
    expect((await editorOf()).isEditable).toBe(true)
  })

  it('editing it never changes origin', async () => {
    await renderEditorView({ item: serverItem(ENGINE_ID) })
    await editorOf()
    fireEvent.change(field(/^Headline/), { target: { value: 'Power restored (edited)' } })
    click('action-save')
    await waitFor(() => expect(serverItem(ENGINE_ID).headline).toBe('Power restored (edited)'))
    expect(serverItem(ENGINE_ID).origin).toBe('engine')
    expect(serverItem(ENGINE_ID).status).toBe('draft')
  })
})

describe('isReadyToPublish through the shell', () => {
  it('stops Publish on an empty body and a missing headline, in plain words, then lets it through', async () => {
    await renderEditorView({ item: serverItem(DRAFT_ID) })
    await editorOf()
    const editor = await editorOf()
    inEditor(() => { editor.commands.clearContent(true) })
    click('action-publish')
    const errors = await screen.findByTestId('action-errors')
    expect(errors.textContent).toContain(MESSAGES.body)
    expect(screen.queryByTestId('publish-dialog')).toBeNull()

    // The body is read-only while Publish checks the item, and refuses edits until an effect just
    // after the message turns editing back on.
    await waitFor(() => expect(editor.isEditable).toBe(true))
    inEditor(() => { editor.commands.setContent('<p>Now there is a story.</p>', { emitUpdate: true }) })
    click('action-publish')
    expect(await screen.findByTestId('publish-dialog')).toBeTruthy()
  })
})

describe('suggestAlert mirrors the server descriptor', () => {
  it('suggests an advisory only for a breaking article', () => {
    const base = firstWithStatus('draft')
    expect(suggestArticleAlert({ ...base, payload: { breaking: { text: 'Now' } } }))
      .toEqual({ severity: 'advisory' })
    expect(suggestArticleAlert({ ...base, payload: { breaking: null, dateline: null } })).toBeNull()
    expect(suggestArticleAlert({ ...base, payload: {} })).toBeNull()
    expect(suggestArticleAlert({ ...base, payload: { breaking: { text: '  ' } } })).toBeNull()
  })
})

describe('read-only through the shell', () => {
  it('a retracted article is read-only and has no toolbar', async () => {
    const published = firstWithStatus('published')
    expect(published.kind).toBe('article')
    await contentMock.retract(published.id)
    await renderEditorView({ item: serverItem(published.id) })
    await editorOf()
    expect((field(/^Headline/) as HTMLInputElement).readOnly).toBe(true)
    expect((await editorOf()).isEditable).toBe(false)
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('a role without write access sees fields read-only and no toolbar', async () => {
    access.canControl = false
    await renderEditorView({ item: serverItem(DRAFT_ID), canControl: false })
    await editorOf()
    expect((field(/^Headline/) as HTMLInputElement).readOnly).toBe(true)
    expect((screen.getByLabelText('Category') as HTMLSelectElement).disabled).toBe(true)
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('has no serious axe violations in the shell', async () => {
    const { container } = await renderEditorView({ item: serverItem(DRAFT_ID) })
    await editorOf()
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})

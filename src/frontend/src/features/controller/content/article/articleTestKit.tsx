/**
 * features/controller/content/article/articleTestKit.tsx
 * ---------------------------------------------------------------------------
 * TEST-ONLY (never imported by product code). `ArticleHost` stands in for the shell's editor slot:
 * it owns a draft, passes the real `ContentKindEditorProps` contract to `ArticleEditor` and shows
 * the
 * draft as JSON, so a test asserts on exactly what the shell would hold and send. `replaceDraft`
 * mimics a wholesale replacement (new draft + a bumped `draftEpoch`). The Tiptap `Editor` is
 * reached
 * through the node Tiptap stamps on its DOM (`editorOf`), since jsdom cannot type into a
 * contenteditable the way a browser does.
 */

/* eslint-disable react-refresh/only-export-components -- test-only helper, never fast-refreshed. */
import { StrictMode, useState, type ReactElement } from 'react'
import { act, screen } from '@testing-library/react'
import { renderRunSheet } from '../../runSheet/runSheetTestHarness'
import type { Editor } from '@tiptap/react'
import type { ContentWriteRequest } from '@/features/channels/contract'
import { blankDraft } from '../draftModel'
import type { ContentKindEditorProps, ContentEditableFields } from '../kindEditors'
import type { StaffOutletDto } from '../types'
import { outletsOf } from '../contentTestKit'
import { ArticleEditor } from './ArticleEditor'
import { installProseMirrorPolyfills } from './articleTestSetup'

installProseMirrorPolyfills()

/**
 * Mounts `ui` under the console's provider stack AND `<StrictMode>`, as `main.tsx` does: StrictMode
 * runs every effect twice and Tiptap destroys and re-creates its editor, which once crashed the
 * editor on open. Every article test renders through here so that class of bug cannot hide.
 */
export function renderArticle(ui: ReactElement) {
  return renderRunSheet(<StrictMode>{ui}</StrictMode>)
}

export function articleDraft(
  outlet: StaffOutletDto,
  overrides: Partial<ContentWriteRequest> = {},
): ContentWriteRequest {
  return { ...blankDraft('article', outlet.id), headline: 'Flood warning', ...overrides }
}

export async function newsOutlet(): Promise<StaffOutletDto> {
  const outlet = (await outletsOf('news'))[0]
  if (!outlet) throw new Error('no news outlet in the mock')
  return outlet
}

export interface ArticleHostProps {
  readonly initial: ContentWriteRequest
  readonly outlet: StaffOutletDto | null
  readonly readOnly?: boolean
  readonly mode?: ContentKindEditorProps['mode']
  readonly validation?: readonly string[]
  readonly item?: ContentKindEditorProps['item']
  readonly replacement?: ContentWriteRequest
  /** Called with every patch the editor reports (the shell's `change`). */
  readonly onChangeSpy?: (patch: Partial<ContentEditableFields>) => void
}

export function ArticleHost(props: ArticleHostProps) {
  const [draft, setDraft] = useState(props.initial)
  const [epoch, setEpoch] = useState(0)
  const [locked, setLocked] = useState(props.readOnly ?? false)
  const patch = (change: Partial<ContentEditableFields>) => {
    props.onChangeSpy?.(change)
    setDraft(current => ({ ...current, ...change }))
  }
  return (
    <div>
      <ArticleEditor
        kind="article"
        mode={props.mode ?? 'edit'}
        draft={draft}
        item={props.item ?? null}
        outlet={props.outlet}
        draftEpoch={epoch}
        onChange={patch}
        onPayloadChange={payload => patch({ payload })}
        onSave={() => Promise.resolve()}
        saveState="idle"
        validation={{ messages: props.validation ?? [] }}
        readOnly={locked}
        ownsDeliveryOptions={false}
      />
      <button
        type="button"
        data-testid="host-replace"
        onClick={() => {
          setDraft(props.replacement ?? draft)
          setEpoch(value => value + 1)
        }}
      >
        replace
      </button>
      <button
        type="button"
        data-testid="host-quiet-body"
        onClick={() => patch({ bodyHtml: '<p>Changed behind the editor</p>' })}
      >
        quiet body change
      </button>
      <button type="button" data-testid="host-lock" onClick={() => setLocked(value => !value)}>
        lock
      </button>
      <pre data-testid="host-draft">{JSON.stringify(draft)}</pre>
    </div>
  )
}

/** The draft the host currently holds. */
export function heldDraft(): ContentWriteRequest {
  return JSON.parse(screen.getByTestId('host-draft').textContent ?? '{}') as ContentWriteRequest
}

/** The live Tiptap editor behind the body field. */
export async function editorOf(): Promise<Editor> {
  const dom = await screen.findByTestId('article-body-editable') as HTMLElement & { editor?: Editor }
  if (!dom.editor) throw new Error('the body element carries no Tiptap editor')
  return dom.editor
}

/** Runs an editor action inside `act` so React flushes the resulting update. */
export function inEditor(action: () => void): void {
  act(() => { action() })
}

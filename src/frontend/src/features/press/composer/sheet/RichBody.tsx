/**
 * features/press/composer/sheet/RichBody.tsx
 * ---------------------------------------------------------------------------
 * THE RELEASE BODY EDITOR (press-room story 07; PRS-002, Q-03, NFR-001, NFR-004): a Tiptap
 * rich-text field whose schema is the server's `rich-tables` allowlist (`body/bodySchema.ts`):
 * headings h2-h4, lists, quotes, tables, bold / italic and safe links, nothing else. It is the
 * PRIMARY input on the sheet, and WORD PASTE IS FIRST-CLASS: pasted HTML goes through
 * `cleanPastedHtml` (Word's fake lists become real lists, h1 becomes h2, mso noise goes) and
 * then through the schema, so what is kept is exactly what the server will keep; a pasted
 * script, handler or `javascript:` link is not representable and is simply not there. The
 * author HTML is never assigned to `innerHTML` (content security, NFR-004); the server
 * sanitizer stays the authority.
 *
 * PARTICIPANT world, CSS Module over the skin variables: this is the sheet's own paper, not a
 * CMS control and not the staff article editor (which it borrows ideas from but not code).
 *
 * CONTRACT. `initialHtml` is read ONCE at mount; afterwards the editor owns the text and
 * reports each change with `onChange(html)` ('' for an empty body). The parent remounts it
 * with a new `key` to replace the body wholesale (a reload after a 409). `editable=false`
 * removes the toolbar and makes the text read-only (a locked release).
 *
 * ACCESSIBILITY. A labelled `role="toolbar"` that is ONE tab stop (roving focus: Left / Right,
 * Home / End; Tab leaves for the text). Every control is a real button with an accessible name
 * and `aria-pressed` for toggles; Ctrl+K opens the link panel (an inline, labelled field; a
 * refused address is announced as text plus an icon). Table tools appear only while the cursor
 * is in a table (a compact bar on a phone). Targets are 44px on coarse pointers (CSS).
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faBold,
  faCircleExclamation,
  faItalic,
  faLink,
  faListOl,
  faListUl,
  faQuoteLeft,
  faRotateLeft,
  faRotateRight,
  faTable,
} from '@fortawesome/free-solid-svg-icons'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react'
import { cleanPastedHtml, emitBodyHtml, isAllowedHref, releaseBodyExtensions } from './body/bodySchema'
import styles from './sheet.module.css'

export interface RichBodyProps {
  /** The body HTML the document starts from (read once, at mount). */
  readonly initialHtml: string
  readonly editable: boolean
  /** Called with the emitted HTML after each edit ('' for an empty body). */
  readonly onChange: (html: string) => void
  /** Called when focus leaves the editor and its toolbar (the sheet saves on blur). */
  readonly onBlur?: () => void
  /** The page's polite region: a refused link address is said through it. */
  readonly onAnnounce?: (text: string) => void
}

export const LINK_ERROR =
  'Use a web address starting with https:// or http://, a mailto: address, or a path starting with /.'

interface ToolItem {
  readonly id: string
  /**
   * The accessible name. A button that shows `text` must have each of its words in its name, in
   * order (WCAG 2.5.3 Label in Name): "H2 Heading", not "Heading". Headings match the staff editor.
   */
  readonly label: string
  readonly icon?: IconDefinition
  readonly text?: string
  readonly shortcut?: string
  readonly toggle: boolean
}

const TOOLS: readonly ToolItem[] = [
  { id: 'bold', label: 'Bold', icon: faBold, shortcut: 'Control+B', toggle: true },
  { id: 'italic', label: 'Italic', icon: faItalic, shortcut: 'Control+I', toggle: true },
  { id: 'h2', label: 'H2 Heading', text: 'H2', toggle: true },
  { id: 'h3', label: 'H3 Subheading', text: 'H3', toggle: true },
  { id: 'h4', label: 'H4 Heading', text: 'H4', toggle: true },
  { id: 'bulletList', label: 'Bulleted list', icon: faListUl, toggle: true },
  { id: 'orderedList', label: 'Numbered list', icon: faListOl, toggle: true },
  { id: 'quote', label: 'Quote', icon: faQuoteLeft, toggle: true },
  { id: 'link', label: 'Link', icon: faLink, shortcut: 'Control+K', toggle: true },
  { id: 'table', label: 'Insert table', icon: faTable, toggle: false },
  { id: 'undo', label: 'Undo', icon: faRotateLeft, shortcut: 'Control+Z', toggle: false },
  { id: 'redo', label: 'Redo', icon: faRotateRight, shortcut: 'Control+Shift+Z', toggle: false },
]

const TABLE_TOOLS: readonly ToolItem[] = [
  { id: 'addRow', label: 'Add a row below', text: '+ Row', toggle: false },
  { id: 'addColumn', label: 'Add a column to the right', text: '+ Column', toggle: false },
  { id: 'deleteRow', label: 'Delete this row', text: '\u2212 Row', toggle: false },
  { id: 'deleteColumn', label: 'Delete this column', text: '\u2212 Column', toggle: false },
  { id: 'deleteTable', label: 'Delete table', text: 'Delete table', toggle: false },
]

export function RichBody({
  initialHtml, editable, onChange, onBlur, onAnnounce,
}: RichBodyProps) {
  const labelId = useId()
  const linkFieldId = useId()
  const hintId = useId()
  const changeRef = useRef(onChange)
  const blurRef = useRef(onBlur)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkValue, setLinkValue] = useState('')
  const [linkError, setLinkError] = useState(false)

  useEffect(() => {
    changeRef.current = onChange
    blurRef.current = onBlur
  })

  const extensions = useMemo(() => releaseBodyExtensions(), [])
  const editorProps = useMemo(() => ({
    attributes: {
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-labelledby': labelId,
      'data-testid': 'release-body-editable',
    },
    // Word first-class: repair what the schema cannot see (fake lists, h1) before it parses.
    transformPastedHTML: (html: string) => cleanPastedHtml(html),
  }), [labelId])

  // Per editor INSTANCE (StrictMode can hand this component a second one): an update that
  // changes nothing is never reported, so opening a release does not dirty it.
  const lastEmitted = useRef<{ readonly editor: Editor, readonly html: string } | null>(null)

  const editor = useEditor({
    extensions,
    content: initialHtml === '' ? '' : cleanPastedHtml(initialHtml),
    editable,
    editorProps,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    onUpdate: ({ editor: live }) => {
      if (live.isDestroyed) return
      const next = emitBodyHtml(live)
      const last = lastEmitted.current
      if (last !== null && last.editor === live && last.html === next) return
      lastEmitted.current = { editor: live, html: next }
      changeRef.current(next)
    },
  })

  useEffect(() => {
    if (editor.isDestroyed) return
    if (lastEmitted.current?.editor !== editor) {
      lastEmitted.current = { editor, html: emitBodyHtml(editor) }
    }
  }, [editor])

  useEffect(() => {
    if (editor.isDestroyed) return
    editor.setEditable(editable, false)
    editor.view.dom.setAttribute('aria-readonly', String(!editable))
    // A read-only body keeps a tab stop so a keyboard user can still select and copy it.
    if (editable) editor.view.dom.removeAttribute('tabindex')
    else editor.view.dom.setAttribute('tabindex', '0')
    if (editable) editor.view.dom.setAttribute('aria-describedby', hintId)
    else editor.view.dom.removeAttribute('aria-describedby')
  }, [editor, editable, hintId])

  const state = useEditorState({
    editor,
    selector: ({ editor: live }) => ({
      bold: live.isActive('bold'),
      italic: live.isActive('italic'),
      h2: live.isActive('heading', { level: 2 }),
      h3: live.isActive('heading', { level: 3 }),
      h4: live.isActive('heading', { level: 4 }),
      bulletList: live.isActive('bulletList'),
      orderedList: live.isActive('orderedList'),
      quote: live.isActive('blockquote'),
      link: live.isActive('link'),
      inTable: live.isActive('table'),
      empty: live.isEmpty,
    }),
  })

  const closeLink = useCallback(() => {
    setLinkOpen(false)
    setLinkError(false)
    editor.commands.focus()
  }, [editor])

  const openLink = useCallback(() => {
    const current: unknown = editor.getAttributes('link').href
    setLinkValue(typeof current === 'string' ? current : '')
    setLinkError(false)
    setLinkOpen(true)
  }, [editor])

  const applyLink = () => {
    const href = linkValue.trim()
    if (href === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run()
      closeLink()
      return
    }
    if (!isAllowedHref(href)) {
      setLinkError(true)
      onAnnounce?.(LINK_ERROR)
      return
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href }).run()
    closeLink()
  }

  const run = (id: string) => {
    const chain = editor.chain()
    switch (id) {
      case 'bold': chain.toggleBold().run(); break
      case 'italic': chain.toggleItalic().run(); break
      case 'h2': chain.toggleHeading({ level: 2 }).run(); break
      case 'h3': chain.toggleHeading({ level: 3 }).run(); break
      case 'h4': chain.toggleHeading({ level: 4 }).run(); break
      case 'bulletList': chain.toggleBulletList().run(); break
      case 'orderedList': chain.toggleOrderedList().run(); break
      case 'quote': chain.toggleBlockquote().run(); break
      case 'link': openLink(); break
      case 'table': chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); break
      case 'addRow': chain.addRowAfter().run(); break
      case 'addColumn': chain.addColumnAfter().run(); break
      case 'deleteRow': chain.deleteRow().run(); break
      case 'deleteColumn': chain.deleteColumn().run(); break
      case 'deleteTable': chain.deleteTable().run(); break
      case 'undo': chain.undo().run(); break
      case 'redo': chain.redo().run(); break
      default: break
    }
  }

  const onToolbarKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(toolbarRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
    if (buttons.length === 0) return
    const current = buttons.findIndex(button => button === document.activeElement)
    let next = -1
    if (event.key === 'ArrowRight') next = (current + 1) % buttons.length
    else if (event.key === 'ArrowLeft') next = (current - 1 + buttons.length) % buttons.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = buttons.length - 1
    if (next < 0) return
    event.preventDefault()
    setActiveIndex(next)
    buttons[next]?.focus()
  }

  const onEditorKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (editable && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault()
      openLink()
    }
  }

  // The sheet saves on blur: only when focus leaves the whole body (editor + toolbar + panel).
  const onFocusOut = (event: React.FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget
    if (next instanceof Node && wrapRef.current?.contains(next)) return
    blurRef.current?.()
  }

  const tools = state.inTable ? [...TOOLS, ...TABLE_TOOLS] : TOOLS
  const clampedIndex = Math.min(activeIndex, tools.length - 1)

  return (
    <div ref={wrapRef} className={styles.bodyWrap} onBlur={onFocusOut} data-testid="release-body">
      <span id={labelId} className={styles.srOnly}>Release body</span>
      {editable
        ? (
          <div
            ref={toolbarRef}
            role="toolbar"
            aria-label="Release body formatting"
            aria-orientation="horizontal"
            className={styles.toolbar}
            onKeyDown={onToolbarKeyDown}
            data-testid="release-body-toolbar"
          >
            {tools.map((item, index) => {
              const pressed = item.toggle ? state[item.id as keyof typeof state] : undefined
              return (
                <button
                  key={item.id}
                  type="button"
                  className={styles.tool}
                  aria-label={item.label}
                  aria-pressed={pressed}
                  aria-keyshortcuts={item.shortcut}
                  title={item.shortcut ? `${item.label} (${item.shortcut.replace('Control', 'Ctrl')})` : item.label}
                  tabIndex={index === clampedIndex ? 0 : -1}
                  data-testid={`body-tool-${item.id}`}
                  onFocus={() => setActiveIndex(index)}
                  // Keep the text selection: a mouse press must not steal focus from the editor.
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => run(item.id)}
                >
                  {item.icon ? <FontAwesomeIcon icon={item.icon} aria-hidden="true" /> : item.text}
                </button>
              )
            })}
          </div>
        )
        : null}

      {editable
        ? (
          <p id={hintId} className={styles.srOnly}>
            Formatting shortcuts: Control B bold, Control I italic, Control K link. In the toolbar,
            Left and Right arrows move between buttons. You can paste from Word.
          </p>
        )
        : null}

      {editable && linkOpen
        ? (
          <div
            role="group"
            aria-label="Edit link"
            className={styles.linkPanel}
            data-testid="body-link-panel"
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.stopPropagation()
                closeLink()
              }
            }}
          >
            <label htmlFor={linkFieldId}>Link address</label>
            <input
              id={linkFieldId}
              className={styles.linkInput}
              value={linkValue}
              autoFocus
              aria-invalid={linkError}
              aria-describedby={linkError ? `${linkFieldId}-error` : undefined}
              onChange={event => { setLinkValue(event.target.value); setLinkError(false) }}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  applyLink()
                }
              }}
            />
            <button type="button" className={styles.pill} onClick={applyLink}>Apply link</button>
            <button type="button" className={styles.pill} onClick={closeLink}>Cancel</button>
            {linkError
              ? (
                <p id={`${linkFieldId}-error`} className={`${styles.fieldError} ${styles.fullWidth}`}>
                  <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
                  {LINK_ERROR}
                </p>
              )
              : null}
          </div>
        )
        : null}

      <div className={styles.editor} data-empty={state.empty} onKeyDown={onEditorKeyDown}>
        <EditorContent editor={editor} />
      </div>
    </div>
  )
}

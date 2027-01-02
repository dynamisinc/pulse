/**
 * features/controller/content/article/BodyEditor.tsx
 * ---------------------------------------------------------------------------
 * The article BODY editor (news-network story 17, NWS-020, NFR-004): a Tiptap rich-text field
 * restricted to the server's `article-rich` allowlist by the schema in `bodySchema.ts`. STAFF
 * world:
 * COBRA components + FontAwesome; the editing area is neutral staff chrome, never a participant
 * skin.
 *
 * CONTRACT WITH THE SHELL. Controlled by `html` only at mount: the document is built from it once.
 * After that the editor owns the text and reports each edit with `onHtmlChange(html)`; it never
 * re-reads `html`, so an edit's echo cannot reset the cursor. `ArticleEditor` mounts this with
 * `key={draftEpoch}`, so a wholesale replacement of the draft (reload, conflict overwrite, adopt
 * after publish) builds a fresh editor from the new body, and the user's own typing never does.
 * `readOnly` turns editing off and removes the toolbar entirely (absent, not disabled).
 * `onEditorReady` hands the Tiptap `Editor` to the media inserter so it can insert a figure.
 *
 * TOOLBAR (a labelled `role="toolbar"`). ROVING FOCUS: the toolbar is ONE tab stop; Left / Right
 * move between buttons, Home / End jump to the first / last; Tab leaves it for the editing area.
 * Every button is a real `<button>` with an accessible name and, for toggles, `aria-pressed`.
 * Shortcuts: Mod-B bold, Mod-I italic, Mod-Z undo, Mod-Shift-Z redo (Tiptap's own keymap), and
 * Mod-K
 * opens the link panel. The buttons keep the text selection (mouse-down is not allowed to steal
 * focus).
 *
 * LINKS use an inline panel (a labelled field + Apply / Remove link). An address the server would
 * strip (`javascript:`, `data:`, a bare word) is refused here with an error that is text plus an
 * icon.
 *
 * CONTENT SECURITY (NFR-004). Author HTML is parsed through the schema into a ProseMirror document
 * and serialized back out of it; it is never assigned to `innerHTML` / `dangerouslySetInnerHTML`.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Box } from '@mui/material'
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
import { EditorContent, useEditor, useEditorState, type Editor, type Extensions } from '@tiptap/react'
import { CobraPrimaryButton, CobraSecondaryButton, CobraTextField } from '@/theme/styledComponents'
import { articleExtensions, emitBodyHtml, isAllowedHref } from './bodySchema'

/**
 * Which schema and toolbar a body editor uses. ABSENT = the article's (`article-rich`), exactly as
 * before. The release body (press-room story 13) passes its own: the server's `rich-tables`
 * allowlist has tables and h4 and no cite / pull quote. Pass a CONSTANT object (it is read once per
 * mounted editor).
 */
export interface BodyProfile {
  /** A fresh extension list (the schema: what the editor can hold and emit). */
  readonly extensions: () => Extensions
  /** The toolbar item ids to show, in order (see `ITEMS`). */
  readonly tools: readonly string[]
  /** The toolbar's accessible name. */
  readonly toolbarLabel: string
}

export interface BodyEditorProps {
  readonly profile?: BodyProfile
  /** The body HTML the document starts from (read once, at mount). */
  readonly html: string
  readonly readOnly: boolean
  /** Called with the emitted HTML after each edit (`''` for an empty body). */
  readonly onHtmlChange: (html: string) => void
  /** Called once with the live editor (and with `null` when it goes away). */
  readonly onEditorReady?: (editor: Editor | null) => void
}

export const LINK_ERROR =
  'Use a web address starting with https:// or http://, a mailto: address, or a path starting with /.'

interface ToolbarItem {
  readonly id: string
  readonly label: string
  readonly icon?: IconDefinition
  readonly text?: string
  readonly shortcut?: string
  readonly toggle: boolean
  /** Shown only while the cursor is inside a table. */
  readonly inTable?: boolean
}

const ITEMS: readonly ToolbarItem[] = [
  { id: 'bold', label: 'Bold', icon: faBold, shortcut: 'Ctrl+B', toggle: true },
  { id: 'italic', label: 'Italic', icon: faItalic, shortcut: 'Ctrl+I', toggle: true },
  { id: 'h2', label: 'H2 Heading', text: 'H2', toggle: true },
  { id: 'h3', label: 'H3 Subheading', text: 'H3', toggle: true },
  { id: 'h4', label: 'H4 Heading', text: 'H4', toggle: true },
  { id: 'bulletList', label: 'Bulleted list', icon: faListUl, toggle: true },
  { id: 'orderedList', label: 'Numbered list', icon: faListOl, toggle: true },
  { id: 'blockquote', label: 'Quote', icon: faQuoteLeft, toggle: true },
  { id: 'pullQuote', label: 'Pull quote', icon: faQuoteLeft, toggle: true },
  { id: 'attribution', label: 'Cite: add quote attribution', text: 'Cite', toggle: false },
  { id: 'link', label: 'Link', icon: faLink, shortcut: 'Ctrl+K', toggle: true },
  { id: 'table', label: 'Insert table', icon: faTable, toggle: false },
  { id: 'addRow', label: 'Add row below', text: '+Row', toggle: false, inTable: true },
  { id: 'addColumn', label: 'Add column after', text: '+Column', toggle: false, inTable: true },
  { id: 'deleteRow', label: 'Delete row', text: '-Row', toggle: false, inTable: true },
  { id: 'deleteColumn', label: 'Delete column', text: '-Column', toggle: false, inTable: true },
  { id: 'deleteTable', label: 'Delete table', text: '-Table', toggle: false, inTable: true },
  { id: 'undo', label: 'Undo', icon: faRotateLeft, shortcut: 'Ctrl+Z', toggle: false },
  { id: 'redo', label: 'Redo', icon: faRotateRight, shortcut: 'Ctrl+Shift+Z', toggle: false },
]

/** The article toolbar (the default profile): every item but the release-only ones. */
const ARTICLE_TOOLS: readonly string[] = [
  'bold', 'italic', 'h2', 'h3', 'bulletList', 'orderedList', 'pullQuote', 'attribution', 'link',
  'undo', 'redo',
]

/** Adds an (empty) attribution to the blockquote the cursor is in, when it has none. */
function addAttribution(editor: Editor): boolean {
  const { state } = editor
  const { $from } = state.selection
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth)
    if (node.type.name !== 'blockquote') continue
    if (node.lastChild?.type.name === 'cite') return false
    const cite = state.schema.nodes.cite
    if (cite === undefined) return false
    const end = $from.end(depth)
    const tr = state.tr.insert(end, cite.create())
    editor.view.dispatch(tr)
    editor.commands.focus(end + 1)
    return true
  }
  return false
}

export function BodyEditor(
  { profile, html, readOnly, onHtmlChange, onEditorReady }: BodyEditorProps,
) {
  const labelId = useId()
  const linkFieldId = useId()
  const hintId = useId()
  const changeRef = useRef(onHtmlChange)
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  // The roving tab stop is the tool's id, not its position: the shown tools change (table tools
  // come and go), and an id that is no longer shown falls back to the first one.
  const [activeTool, setActiveTool] = useState('')
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkValue, setLinkValue] = useState('')
  const [linkError, setLinkError] = useState(false)

  useEffect(() => { changeRef.current = onHtmlChange }, [onHtmlChange])

  // Stable across renders (one set per mounted editor; a new epoch remounts this component).
  const extensions = useMemo(() => profile?.extensions() ?? articleExtensions(), [profile])
  const editorProps = useMemo(() => ({
    attributes: {
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-labelledby': labelId,
      'data-testid': 'article-body-editable',
    },
  }), [labelId])
  // The last HTML this editor reported, per editor INSTANCE (seeded with the loaded body in its
  // normalized form), so an update that changes nothing is never reported: opening an article must
  // not dirty the draft. Keyed to the instance because StrictMode (and Tiptap's deferred destroy)
  // can hand this component a second editor.
  const lastEmitted = useRef<{ readonly editor: Editor, readonly html: string } | null>(null)

  const editor = useEditor({
    extensions,
    content: html,
    editable: !readOnly,
    editorProps,
    // Client-only app: create the editor on the first render (Tiptap's default, stated here).
    // Tiptap
    // destroys it on a deferred timer, so StrictMode's simulated unmount does not leave a dead one.
    immediatelyRender: true,
    // A change of selection or marks re-renders through `useEditorState`, not on every transaction.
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

  // Every effect below can run against an editor that React or Tiptap has already destroyed (the
  // double effect run of StrictMode). Touching one throws, so each is guarded and re-runs for the
  // live instance when `editor` changes.
  useEffect(() => {
    if (editor.isDestroyed) return
    if (lastEmitted.current?.editor !== editor) {
      lastEmitted.current = { editor, html: emitBodyHtml(editor) }
    }
  }, [editor])

  useEffect(() => {
    if (editor.isDestroyed) return
    // `false`: Tiptap's `setEditable` otherwise emits an `update` event, which is not an edit.
    editor.setEditable(!readOnly, false)
    editor.view.dom.setAttribute('aria-readonly', String(readOnly))
    if (readOnly) {
      editor.view.dom.removeAttribute('aria-describedby')
      setLinkOpen(false)
    } else {
      editor.view.dom.setAttribute('aria-describedby', hintId)
    }
  }, [editor, readOnly, hintId])

  useEffect(() => {
    if (editor.isDestroyed) return undefined
    onEditorReady?.(editor)
    return () => onEditorReady?.(null)
  }, [editor, onEditorReady])

  const active = useEditorState({
    editor,
    selector: ({ editor: live }) => ({
      bold: live.isActive('bold'),
      italic: live.isActive('italic'),
      h2: live.isActive('heading', { level: 2 }),
      h3: live.isActive('heading', { level: 3 }),
      h4: live.isActive('heading', { level: 4 }),
      table: live.isActive('table'),
      bulletList: live.isActive('bulletList'),
      orderedList: live.isActive('orderedList'),
      pullQuote: live.isActive('blockquote'),
      blockquote: live.isActive('blockquote'),
      link: live.isActive('link'),
    }),
  })

  const openLink = useCallback(() => {
    const current = editor.getAttributes('link').href
    setLinkValue(typeof current === 'string' ? current : '')
    setLinkError(false)
    setLinkOpen(true)
  }, [editor])

  const closeLink = useCallback(() => {
    setLinkOpen(false)
    setLinkError(false)
    editor.commands.focus()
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
      return
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href }).run()
    closeLink()
  }

  const toolIds = profile?.tools ?? ARTICLE_TOOLS
  const shown = ITEMS.filter(
    item => toolIds.includes(item.id) && (item.inTable !== true || active.table),
  )

  // The toolbar's one tab stop. `shown` shrinks when the cursor leaves a table, so a stored tool
  // that is gone falls back to the first: some button always has the tab stop.
  const stopId = shown.some(item => item.id === activeTool) ? activeTool : shown[0]?.id

  const run = (id: string) => {
    // No `.focus()`: the selection survives in the editor, and focus stays on the toolbar so a
    // keyboard user can keep moving along it (the mouse path never leaves the editor, see
    // onMouseDown).
    const chain = editor.chain()
    switch (id) {
      case 'bold': chain.toggleBold().run(); break
      case 'italic': chain.toggleItalic().run(); break
      case 'h2': chain.toggleHeading({ level: 2 }).run(); break
      case 'h3': chain.toggleHeading({ level: 3 }).run(); break
      case 'h4': chain.toggleHeading({ level: 4 }).run(); break
      case 'table': chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); break
      case 'addRow': chain.addRowAfter().run(); break
      case 'addColumn': chain.addColumnAfter().run(); break
      // Deleting the whole table removes the button just pressed (the table tools only show inside
      // a table), so focus goes back to the editor. A row or column delete keeps its buttons.
      case 'deleteRow': chain.deleteRow().run(); break
      case 'deleteColumn': chain.deleteColumn().run(); break
      case 'deleteTable': chain.deleteTable().focus().run(); break
      case 'bulletList': chain.toggleBulletList().run(); break
      case 'orderedList': chain.toggleOrderedList().run(); break
      case 'blockquote': chain.toggleBlockquote().run(); break
      case 'pullQuote': {
        const wasQuote = editor.isActive('blockquote')
        chain.toggleBlockquote().run()
        if (!wasQuote) editor.chain().updateAttributes('blockquote', { pullQuote: true }).run()
        break
      }
      case 'attribution': addAttribution(editor); break
      case 'link': openLink(); break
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
    setActiveTool(shown[next]?.id ?? '')
    buttons[next]?.focus()
  }

  const onEditorKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!readOnly && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault()
      openLink()
    }
  }

  return (
    <Box data-testid="article-body" sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
      <Box component="span" id={labelId} sx={{ fontSize: 14, fontWeight: 700 }}>
        Body
      </Box>

      {!readOnly ? (
        <Box
          ref={toolbarRef}
          role="toolbar"
          aria-label={profile?.toolbarLabel ?? 'Article body formatting'}
          aria-orientation="horizontal"
          onKeyDown={onToolbarKeyDown}
          data-testid="article-body-toolbar"
          sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}
        >
          {shown.map(item => {
            const pressed = item.toggle ? active[item.id as keyof typeof active] : undefined
            return (
              <CobraSecondaryButton
                key={item.id}
                type="button"
                size="small"
                aria-label={item.label}
                aria-pressed={pressed}
                aria-keyshortcuts={item.shortcut}
                title={item.shortcut ? `${item.label} (${item.shortcut})` : item.label}
                tabIndex={item.id === stopId ? 0 : -1}
                data-testid={`body-tool-${item.id}`}
                onFocus={() => setActiveTool(item.id)}
                onMouseDown={event => event.preventDefault()}
                onClick={() => run(item.id)}
                sx={{
                  minWidth: 36,
                  px: 1,
                  py: 0.25,
                  fontSize: 13,
                  fontWeight: 700,
                  ...(pressed ? { backgroundColor: 'action.selected', borderWidth: 2 } : {}),
                }}
              >
                {item.icon ? <FontAwesomeIcon icon={item.icon} aria-hidden="true" /> : item.text}
              </CobraSecondaryButton>
            )
          })}
        </Box>
      ) : null}

      {!readOnly ? (
        <Box id={hintId} data-testid="body-shortcuts" sx={{ fontSize: 12, color: 'text.secondary' }}>
          Shortcuts: Ctrl+B bold, Ctrl+I italic, Ctrl+K link, Ctrl+Z undo, Ctrl+Shift+Z redo.
          In the toolbar, Left and Right arrows move between buttons.
        </Box>
      ) : null}

      {!readOnly && linkOpen ? (
        <Box
          role="group"
          aria-label="Edit link"
          data-testid="body-link-panel"
          sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'flex-start' }}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              closeLink()
            }
          }}
        >
          <CobraTextField
            id={linkFieldId}
            size="small"
            label="Link address"
            value={linkValue}
            autoFocus
            error={linkError}
            helperText={linkError ? (
              <Box component="span" role="alert" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center' }}>
                <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
                {LINK_ERROR}
              </Box>
            ) : 'Leave empty to remove the link.'}
            onChange={event => { setLinkValue(event.target.value); setLinkError(false) }}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault()
                applyLink()
              }
            }}
            sx={{ minWidth: 280, flex: 1 }}
          />
          <CobraPrimaryButton type="button" size="small" onClick={applyLink} sx={{ mt: 0.5 }}>
            Apply link
          </CobraPrimaryButton>
          <CobraSecondaryButton type="button" size="small" onClick={closeLink} sx={{ mt: 0.5 }}>
            Cancel
          </CobraSecondaryButton>
        </Box>
      ) : null}

      <Box
        onKeyDown={onEditorKeyDown}
        sx={{
          border: '1px solid',
          borderColor: 'divider',
          borderRadius: '4px',
          backgroundColor: 'background.paper',
          '& .ProseMirror': { minHeight: 220, padding: '10px 12px', outline: 'none', fontSize: 15, lineHeight: 1.55 },
          '& .ProseMirror:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' },
          '& .ProseMirror h2': { fontSize: 20, margin: '12px 0 6px' },
          '& .ProseMirror h4': { fontSize: 15, margin: '8px 0 4px' },
          '& .ProseMirror table': { borderCollapse: 'collapse', margin: '8px 0' },
          '& .ProseMirror th, & .ProseMirror td': { border: '1px solid', borderColor: 'divider', padding: '4px 8px', verticalAlign: 'top' },
          '& .ProseMirror th': { fontWeight: 700, textAlign: 'left' },
          '& .ProseMirror td p, & .ProseMirror th p': { margin: 0 },
          '& .ProseMirror .selectedCell': { backgroundColor: 'action.selected' },
          '& .ProseMirror h3': { fontSize: 17, margin: '10px 0 4px' },
          '& .ProseMirror p': { margin: '0 0 8px' },
          '& .ProseMirror a': { textDecoration: 'underline' },
          '& .ProseMirror blockquote': { margin: '8px 0', paddingLeft: '12px', borderLeft: '3px solid', borderColor: 'divider' },
          '& .ProseMirror blockquote.pull-quote': { fontStyle: 'italic', fontSize: 17, borderLeftWidth: '5px' },
          '& .ProseMirror cite::before': { content: '"\\2014  "' },
          '& .ProseMirror cite': { display: 'block', fontSize: 13, fontStyle: 'normal' },
          '& .ProseMirror figure': { margin: '10px 0', padding: '8px', border: '1px dashed', borderColor: 'text.secondary', borderRadius: '4px' },
          '& .ProseMirror figure::before': { content: '"Figure (media " attr(data-media-id) ")"', display: 'block', fontSize: 12, fontWeight: 700 },
          '& .ProseMirror figcaption': { fontSize: 13, minHeight: 20 },
          '& .ProseMirror figcaption:empty::before': { content: '"Caption (optional)"', opacity: 0.6 },
          '& .ProseMirror pulse-post': { display: 'block', margin: '10px 0', padding: '8px', border: '1px solid', borderColor: 'text.secondary', borderRadius: '4px', fontSize: 13 },
          '& .ProseMirror pulse-post::before': { content: '"Embedded Pulse post " attr(data-id)' },
          '& .ProseMirror .ProseMirror-selectednode': { outline: '2px solid', outlineColor: 'primary.main' },
        }}
      >
        <EditorContent editor={editor} />
      </Box>
    </Box>
  )
}

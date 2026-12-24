/**
 * features/controller/portalSetup/ResourceBodyEditor.tsx
 * ---------------------------------------------------------------------------
 * A resource's rich body: the shipped Tiptap `BodyEditor` with a schema limited to what the
 * server's `portal-resource` sanitizer keeps (p, br, strong, em, lists, blockquote, h2-h4,
 * host-relative links). Lazy-loaded so Tiptap stays out of the main bundle. The server sanitizer
 * is the authority (NFR-004). STAFF world.
 */

import { useEffect, useState } from 'react'
import { Box } from '@mui/material'
import type { Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { BodyEditor, type BodyProfile } from '../content/article/BodyEditor'
import { ArticleLink, ReadOnlyGuard } from '../content/article/bodySchema'

const RESOURCE_BODY: BodyProfile = {
  extensions: () => [
    StarterKit.configure({
      heading: { levels: [2, 3, 4] },
      link: false,
      code: false,
      codeBlock: false,
      strike: false,
      underline: false,
      horizontalRule: false,
      trailingNode: false,
    }),
    ArticleLink,
    ReadOnlyGuard,
  ],
  tools: [
    'bold', 'italic', 'h2', 'h3', 'bulletList', 'orderedList', 'blockquote', 'link', 'undo', 'redo',
  ],
  toolbarLabel: 'Resource body formatting',
}

export interface ResourceBodyEditorProps {
  readonly html: string
  readonly onHtmlChange: (html: string) => void
  /** Id of a server error about the body, linked to the editing area. */
  readonly errorId?: string
}

export default function ResourceBodyEditor(
  { html, onHtmlChange, errorId }: ResourceBodyEditorProps,
) {
  const [editor, setEditor] = useState<Editor | null>(null)

  // `BodyEditor` owns the editing area's description (its shortcut hint); add the error to it.
  useEffect(() => {
    if (!editor || editor.isDestroyed || errorId === undefined) return undefined
    const area = editor.view.dom
    const before = area.getAttribute('aria-describedby')
    area.setAttribute('aria-describedby', before ? `${before} ${errorId}` : errorId)
    return () => {
      if (before) area.setAttribute('aria-describedby', before)
      else area.removeAttribute('aria-describedby')
    }
  }, [editor, errorId])

  return (
    <Box>
      <BodyEditor
        profile={RESOURCE_BODY}
        html={html}
        readOnly={false}
        onHtmlChange={onHtmlChange}
        onEditorReady={setEditor}
      />
      <Box sx={{ fontSize: 12, color: 'text.secondary', mt: 0.5 }}>
        Only links to pages on this site (starting with /) are kept. Links to outside web
        addresses are removed when you save.
      </Box>
    </Box>
  )
}

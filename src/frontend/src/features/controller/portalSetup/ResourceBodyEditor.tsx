/**
 * features/controller/portalSetup/ResourceBodyEditor.tsx
 * ---------------------------------------------------------------------------
 * A resource's rich body: the shipped Tiptap `BodyEditor` with a schema limited to what the
 * server's `portal-resource` sanitizer keeps (p, br, strong, em, lists, blockquote, h2-h4,
 * host-relative links). Lazy-loaded so Tiptap stays out of the main bundle. The server sanitizer
 * is the authority (NFR-004). STAFF world.
 */

import { Box } from '@mui/material'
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
}

export default function ResourceBodyEditor({ html, onHtmlChange }: ResourceBodyEditorProps) {
  return (
    <Box>
      <BodyEditor
        profile={RESOURCE_BODY}
        html={html}
        readOnly={false}
        onHtmlChange={onHtmlChange}
      />
      <Box sx={{ fontSize: 12, color: 'text.secondary', mt: 0.5 }}>
        Only links to pages on this site (starting with /) are kept. Links to outside web
        addresses are removed when you save.
      </Box>
    </Box>
  )
}

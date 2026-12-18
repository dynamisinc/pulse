/**
 * features/controller/content/editors/release/releaseBodySchema.ts
 * ---------------------------------------------------------------------------
 * THE CLIENT GATE for a RELEASE body (press-room story 13): the Tiptap / ProseMirror schema
 * restricted to the server's `rich-tables` allowlist (`SanitizerProfileRegistry.cs`,
 * `BuiltInProfiles.RichTables`). STAFF world, no UI. The article body's gate is
 * `article/bodySchema.ts`; this reuses its link mark and read-only guard and differs in what the
 * server allows:
 *
 *   p, br, strong, em, ul, ol, li, blockquote (PLAIN: no pull quote, no cite), h2 h3 h4,
 *   a[href] (the article link rules), and tables: table, tr, th, td (colspan / rowspan).
 *   NOT in the schema: figure / pulse-post (media lives in the article), cite, caption, thead,
 *   tfoot, th[scope] (a pasted caption's text flows in as a paragraph; header-row grouping is
 *   rebuilt as plain rows, which the server accepts).
 *
 * Like the article gate, pasted or loaded HTML is parsed THROUGH the schema, so a pasted Word table
 * stays a table and anything else (`style`, `class`, `<div>`, `<span>`, scripts) is not
 * represented; `editor.getHTML()` can emit only what is declared here. The server remains the
 * authority. Tiptap also writes a `<colgroup>` and a `style` on `<table>` (column widths); the
 * server strips both, and with no resizing no width is ever set.
 */

import StarterKit from '@tiptap/starter-kit'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { Editor } from '@tiptap/react'
import { ArticleLink, ReadOnlyGuard, emitBodyHtml } from '../../article/bodySchema'

/** The full extension list for a release body. A fresh array each call. */
export function releaseExtensions() {
  return [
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
    Table.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
    ReadOnlyGuard,
  ]
}

/** `html` as the release schema would hold and emit it (a headless editor). */
export function normalizeReleaseBodyHtml(html: string): string {
  const editor = new Editor({ extensions: releaseExtensions(), content: html })
  try {
    return emitBodyHtml(editor)
  } finally {
    editor.destroy()
  }
}

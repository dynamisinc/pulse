/**
 * features/controller/content/article/figureInsert.ts
 * ---------------------------------------------------------------------------
 * Where a new body `<figure>` goes (news-network story 17). STAFF world, no UI. Part of the lazy
 * editor chunk (it needs ProseMirror).
 *
 * A figure is a BLOCK. Inserting it "at the cursor" with `insertContent` splits whatever the cursor
 * is in: inside a figcaption it split that figure into two with the same media id; mid-paragraph it
 * cut the paragraph in half. So it always goes at a block boundary:
 *   - cursor inside a figure            -> right after that figure;
 *   - otherwise (paragraph, heading, list item, quote, ...) -> right after the top-level block the
 *     cursor is in, never splitting it;
 *   - a document that is only one empty paragraph -> replaces that paragraph.
 * The cursor then rests in the new figure's caption.
 */

import type { Editor } from '@tiptap/react'
import { TextSelection } from '@tiptap/pm/state'

/** Inserts a figure for `mediaId`; returns false when the schema or editor cannot take it. */
export function insertFigure(editor: Editor, mediaId: string): boolean {
  if (editor.isDestroyed) return false
  const { state } = editor
  const { figure, figcaption } = state.schema.nodes
  if (figure === undefined || figcaption === undefined) return false
  const node = figure.create({ mediaId }, figcaption.create())

  const { doc, selection } = state
  const first = doc.firstChild
  const onlyBlank = doc.childCount === 1 && first !== null
    && first.type.name === 'paragraph' && first.content.size === 0

  const tr = state.tr
  let at: number
  if (onlyBlank) {
    tr.replaceWith(0, doc.content.size, node)
    at = 0
  } else {
    const $to = selection.$to
    // Depth 0: the selection is a node selection of a top-level block (an embedded post, a figure).
    at = $to.depth === 0 ? selection.to : $to.after(1)
    tr.insert(at, node)
  }
  // Into the caption: figure open token (+1), figcaption open token (+1).
  tr.setSelection(TextSelection.near(tr.doc.resolve(at + 2)))
  editor.view.dispatch(tr.scrollIntoView())
  return true
}

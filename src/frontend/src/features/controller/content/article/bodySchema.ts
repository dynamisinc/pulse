/**
 * features/controller/content/article/bodySchema.ts
 * ---------------------------------------------------------------------------
 * THE CLIENT GATE for the article body (news-network story 17, NWS-020, NFR-004): the Tiptap /
 * ProseMirror schema, restricted to the server's `article-rich` allowlist
 * (src/Pulse.WebApi/Features/News/ArticleBodyProfile.cs; markup contract in
 * Features/News/README.md).
 * STAFF world, no UI.
 *
 * HOW IT IS A GATE. ProseMirror only builds nodes and marks its schema knows. HTML that is loaded
 * (`content`), pasted or dropped is parsed THROUGH the schema, so anything outside it never becomes
 * part of the document: `<script>` / `<style>` (with their contents), `<img>`, `<iframe>`, tables,
 * `<h1>` / `<h4>`, `<div>` / `<span>` wrappers, every `on*` handler and every `style` attribute are
 * simply not represented. What we then EMIT is `editor.getHTML()`, serialized from that document,
 * so it can contain only the nodes below and the attributes we declare. The server sanitizer stays
 * the authority (it rebuilds the body again); this keeps the editor from ever holding, showing or
 * sending anything it would strip, and means the editor itself never executes author markup.
 *
 * WHAT IS ALLOWED (and so emitted):
 *   p, br, strong, em, h2, h3, ul, ol, li,
 *   blockquote (optionally class="pull-quote", nothing else) holding paragraphs and one trailing
 *   cite,
 *   figure[data-media-id] > figcaption   (the media itself lives in the item's `media[]`, never
 *   `img`),
 *   a[href]   (http, https, mailto, or a host-relative path; NO target / rel / class / title: the
 *              server forces `rel` itself and strips the rest),
 *   <pulse-post data-id></pulse-post>    (an embedded-post placeholder; round-trips, see below).
 *
 * `data-media-id` / `data-id` accept the client's `[A-Za-z0-9_-]{1,64}` (the mock library's ids are
 * not GUIDs). The server is stricter (a GUID) and strips anything else; live ids are GUIDs.
 *
 * PULSE POST EMBEDS. There is no picker yet (it needs an in-exercise staff post search that does
 * not
 * exist), but the node is in the schema as an atom so an existing `<pulse-post data-id>` loads,
 * shows as a placeholder block, is kept on every edit and is emitted again unchanged.
 */

import { Editor, Mark, Node as TiptapNode, mergeAttributes } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Blockquote from '@tiptap/extension-blockquote'
import Link from '@tiptap/extension-link'

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

/** A media / post id the schema accepts, else `null`. */
export function cleanId(value: string | null): string | null {
  return value !== null && ID_PATTERN.test(value) ? value : null
}

/**
 * Whether a link target may be kept: http, https, mailto or a host-relative path (`/news/x`, never
 * protocol-relative `//host`). Everything else (`javascript:`, `data:`, `vbscript:`, a bare word)
 * is refused, like the server.
 */
export function isAllowedHref(value: string): boolean {
  const href = value.trim()
  // Whitespace or a control character inside is how a scheme gets smuggled past a prefix test.
  // eslint-disable-next-line no-control-regex
  if (href === '' || /[\u0000- \u007f-\u009f]/.test(href)) return false
  return /^https?:\/\/[^/?#]+/i.test(href) || /^mailto:[^\s]+/i.test(href) || /^\/(?!\/)/.test(href)
}

/** The `<a>`: `href` only. A pasted target / rel / class / title is dropped. */
const ArticleLink: Mark = Link.extend({
  addAttributes() {
    return {
      href: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute('href'),
      },
    }
  },
}).configure({
  autolink: false,
  linkOnPaste: false,
  openOnClick: false,
  // Explicit nulls: `configure` merges over the defaults (target _blank, a forced rel), which the
  // server strips; emit none of them.
  HTMLAttributes: { target: null, rel: null, class: null },
  isAllowedUri: (url: string) => isAllowedHref(url),
})

/** `blockquote`: plain, or exactly `class="pull-quote"`; its attribution is a trailing `cite`. */
const PullQuote = Blockquote.extend({
  content: 'paragraph+ cite?',
  addAttributes() {
    return {
      pullQuote: {
        default: false,
        parseHTML: (element: HTMLElement) => element.getAttribute('class')?.trim() === 'pull-quote',
        renderHTML: (attributes: Record<string, unknown>) =>
          attributes.pullQuote === true ? { class: 'pull-quote' } : {},
      },
    }
  },
})

/** The pull quote's attribution line. Only ever inside a blockquote. */
const Cite = TiptapNode.create({
  name: 'cite',
  content: 'inline*',
  marks: '',
  defining: true,
  // `context` keeps an orphan cite / figcaption from being wrapped into a node it does not belong
  // to.
  parseHTML: () => [{ tag: 'cite', context: 'blockquote/' }],
  renderHTML: () => ['cite', 0],
})

const Figcaption = TiptapNode.create({
  name: 'figcaption',
  content: 'inline*',
  marks: '',
  defining: true,
  parseHTML: () => [{ tag: 'figcaption', context: 'figure/' }],
  renderHTML: () => ['figcaption', 0],
})

/** `figure[data-media-id]`: a reference to an item in `media[]`, with the author's caption. */
const Figure = TiptapNode.create({
  name: 'figure',
  group: 'block',
  content: 'figcaption',
  isolating: true,
  draggable: true,
  addAttributes() {
    return {
      mediaId: {
        default: null,
        parseHTML: (element: HTMLElement) => cleanId(element.getAttribute('data-media-id')),
        renderHTML: (attributes: Record<string, unknown>) =>
          typeof attributes.mediaId === 'string' ? { 'data-media-id': attributes.mediaId } : {},
      },
    }
  },
  parseHTML: () => [{
    tag: 'figure',
    // A figure with no usable id is not a figure: its caption flows in as ordinary text.
    getAttrs: (element: HTMLElement) => cleanId(element.getAttribute('data-media-id')) === null ? false : null,
  }],
  renderHTML: ({ HTMLAttributes }) => ['figure', mergeAttributes(HTMLAttributes), 0],
})

/** `<pulse-post data-id>`: a leaf placeholder for an embedded post. */
const PulsePost = TiptapNode.create({
  name: 'pulsePost',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return {
      postId: {
        default: null,
        parseHTML: (element: HTMLElement) => cleanId(element.getAttribute('data-id')),
        renderHTML: (attributes: Record<string, unknown>) =>
          typeof attributes.postId === 'string' ? { 'data-id': attributes.postId } : {},
      },
    }
  },
  parseHTML: () => [{
    tag: 'pulse-post',
    getAttrs: (element: HTMLElement) => cleanId(element.getAttribute('data-id')) === null ? false : null,
  }],
  renderHTML: ({ HTMLAttributes }) => ['pulse-post', mergeAttributes(HTMLAttributes)],
})

/** The full extension list. A fresh array each call (an editor owns its extension instances). */
export function articleExtensions() {
  return [
    StarterKit.configure({
      heading: { levels: [2, 3] },
      blockquote: false,
      link: false,
      code: false,
      codeBlock: false,
      strike: false,
      underline: false,
      horizontalRule: false,
      trailingNode: false,
    }),
    ArticleLink,
    PullQuote,
    Cite,
    Figure,
    Figcaption,
    PulsePost,
  ]
}

/**
 * The body HTML the editor emits for a document: `''` for an empty one (never `<p></p>`), so an
 * untouched body stays the empty string the shell expects.
 */
export function emitBodyHtml(editor: Editor): string {
  return editor.isEmpty ? '' : editor.getHTML()
}

/**
 * `html` as the schema would hold and emit it (pure, no DOM mounting; a headless editor). Used by
 * tests and anywhere the normal form of a body is needed.
 */
export function normalizeBodyHtml(html: string): string {
  const editor = new Editor({ extensions: articleExtensions(), content: html })
  try {
    return emitBodyHtml(editor)
  } finally {
    editor.destroy()
  }
}

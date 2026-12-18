/**
 * features/press/composer/sheet/body/bodySchema.ts
 * ---------------------------------------------------------------------------
 * THE CLIENT GATE for the release body (press-room story 07, PRS-002, NFR-004): the
 * Tiptap / ProseMirror schema, restricted to the server's `rich-tables` sanitizer profile
 * (`ISanitizerProfileRegistry.RichTables`: p, br, strong, em, ul, ol, li, blockquote,
 * h2-h4, a[href], and the table elements). PARTICIPANT world, no UI.
 *
 * It follows the news-17 article editor's approach (`features/controller/content/article/
 * bodySchema.ts`, a STAFF file tree this surface must not import): ProseMirror only builds
 * nodes and marks its schema knows, so HTML that is loaded, typed or PASTED is parsed THROUGH
 * the schema and anything outside it never becomes part of the document. What the editor then
 * EMITS is `editor.getHTML()` serialized from that document, so it can only contain what is
 * declared below. The server sanitizer stays the authority; this keeps the editor from ever
 * holding, showing or sending what the server would strip, and the editor never executes
 * author markup (nothing here uses `innerHTML` on the live DOM).
 *
 * WORD PASTE IS FIRST-CLASS (PRS-002, Q-03). `cleanPastedHtml` runs before the schema parse:
 * it drops Word's conditional comments, `<style>` and `<o:p>` noise, and turns Word's fake
 * lists (`<p class="MsoListParagraph">` with a "·" / "1." marker span) into real `<ul>` /
 * `<ol>`. Bold / italic / headings / tables / safe links then survive through the schema; every
 * `mso-` class, inline style, script, handler and `javascript:` link is simply not represented.
 *
 * ALLOWED (and so emitted): p, br, strong, em, h2, h3, h4, ul, ol, li, blockquote,
 * a[href] (http, https, mailto, or a host-relative path; no target / rel / class / title),
 * table > tbody > tr > th|td (colspan / rowspan only). Tiptap's table serializer adds a
 * `<colgroup>` and inline `style`; `emitBodyHtml` strips both so the body is exactly the profile.
 */

import { Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Link from '@tiptap/extension-link'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'

/** The one editor-state source of truth for what a link may point at (like the server). */
export function isAllowedHref(value: string): boolean {
  const href = value.trim()
  // Whitespace or a control character inside is how a scheme gets smuggled past a prefix test.
  // eslint-disable-next-line no-control-regex
  if (href === '' || /[\u0000-\u0020\u007f-\u009f]/.test(href)) return false
  return /^https?:\/\/[^/?#]+/i.test(href)
      || /^mailto:[^\s]+/i.test(href)
      || isHostRelativePath(href)
}

/**
 * A host-relative path: a single leading `/`, no `//` start, no `://`, no backslash, no control
 * char.
 */
export function isHostRelativePath(href: string): boolean {
  if (!href.startsWith('/') || href.startsWith('//') || href.includes('://')) return false
  // eslint-disable-next-line no-control-regex
  return !href.includes('\\') && !/[\u0000-\u001f\u007f-\u009f]/.test(href)
}

/** The `<a>`: `href` only. A pasted target / rel / class / title is dropped. */
const ReleaseLink = Link.extend({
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
  // `configure` merges over the defaults (target _blank, a forced rel); emit none of them.
  HTMLAttributes: { target: null, rel: null, class: null },
  isAllowedUri: (url: string) => isAllowedHref(url),
})

/** The full extension list. A fresh array each call; callers keep one per editor. */
export function releaseBodyExtensions() {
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
    ReleaseLink,
    Table.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
  ]
}

// --- Word paste -----------------------------------------------------------------

const MARKER_STYLE = /mso-list:\s*ignore/i
const LIST_PARAGRAPH = /^MsoList/i
const ORDERED_MARKER = /^\s*(?:\d+|[a-z]{1,3}|[ivxlc]+)[.)]\s*$/i

function isWordListParagraph(node: Element): boolean {
  if (node.tagName !== 'P') return false
  const style = node.getAttribute('style') ?? ''
  const listStyle = /mso-list:/i.test(style) && !/mso-list:\s*none/i.test(style)
  return LIST_PARAGRAPH.test(node.getAttribute('class') ?? '') || listStyle
}

/**
 * Word writes a list as consecutive `<p class="MsoListParagraph">` with a marker span
 * (`mso-list:Ignore`). Groups each run into a real `<ul>` / `<ol>` (one flat level: nesting
 * is not in the profile's tables-first body).
 */
function convertWordLists(doc: Document): void {
  const body = doc.body
  let run: Element[] = []
  const flush = () => {
    const first = run[0]
    if (first === undefined) return
    const marker = first.querySelector('span')
    const markerText = Array.from(first.querySelectorAll('span'))
      .find(span => MARKER_STYLE.test(span.getAttribute('style') ?? ''))?.textContent ?? marker?.textContent ?? ''
    const list = doc.createElement(ORDERED_MARKER.test(markerText) ? 'ol' : 'ul')
    for (const paragraph of run) {
      paragraph.querySelectorAll('span').forEach(span => {
        if (MARKER_STYLE.test(span.getAttribute('style') ?? '')) span.remove()
      })
      const item = doc.createElement('li')
      const text = doc.createElement('p')
      while (paragraph.firstChild) text.appendChild(paragraph.firstChild)
      item.appendChild(text)
      list.appendChild(item)
    }
    first.before(list)
    run.forEach(paragraph => paragraph.remove())
    run = []
  }
  for (const child of Array.from(body.children)) {
    if (isWordListParagraph(child)) run.push(child)
    else flush()
  }
  flush()
}

/**
 * Pre-parse clean-up for pasted HTML (Word, but harmless for any source). Pure string in,
 * string out, parsed by an INERT `DOMParser` document: no script runs, nothing is attached to
 * the page. The ProseMirror schema is still the gate; this only repairs what the schema cannot
 * see (Word's fake lists) and removes noise before it can confuse the parse.
 */
export function cleanPastedHtml(html: string): string {
  if (typeof DOMParser === 'undefined') return html
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('style, script, meta, link, title, xml').forEach(node => node.remove())
  convertWordLists(doc)
  // The server maps Word's `<h1>` to `<h2>` (the profile starts at h2); map it here too so the
  // sheet shows what will be kept. `<b>` / `<i>` need no help: the schema reads them as bold /
  // italic.
  doc.querySelectorAll('h1').forEach(h1 => {
    const h2 = doc.createElement('h2')
    while (h1.firstChild) h2.appendChild(h1.firstChild)
    h1.replaceWith(h2)
  })
  // `<o:p>` carries nothing but a no-break space in Word output.
  Array.from(doc.getElementsByTagName('*'))
    .filter(node => node.tagName.toLowerCase().startsWith('o:'))
    .forEach(node => node.replaceWith(...Array.from(node.childNodes)))
  return doc.body.innerHTML
}

// --- emission -------------------------------------------------------------------

/**
 * Removes what Tiptap's table serializer adds beyond the sanitizer profile (colgroup, style,
 * class).
 */
function trimToProfile(html: string): string {
  if (typeof DOMParser === 'undefined' || !html.includes('<table')) return html
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('colgroup').forEach(node => node.remove())
  doc.querySelectorAll('[style], [class], [data-colwidth]').forEach(node => {
    node.removeAttribute('style')
    node.removeAttribute('class')
    node.removeAttribute('data-colwidth')
  })
  return doc.body.innerHTML
}

/**
 * The body HTML the editor emits for a document: `''` for a document that is a single empty
 * paragraph (never `<p></p>`).
 */
export function emitBodyHtml(editor: Editor): string {
  const { doc } = editor.state
  const first = doc.firstChild
  const blank = doc.childCount === 1 && first !== null
    && first.type.name === 'paragraph' && first.content.size === 0
  return blank ? '' : trimToProfile(editor.getHTML())
}

/**
 * `html` as the schema would hold and emit it (pure, a headless editor). Used by tests and
 * anywhere the normal form of a body is needed.
 */
export function normalizeBodyHtml(html: string): string {
  const editor = new Editor({ extensions: releaseBodyExtensions(), content: cleanPastedHtml(html) })
  try {
    return emitBodyHtml(editor)
  } finally {
    editor.destroy()
  }
}

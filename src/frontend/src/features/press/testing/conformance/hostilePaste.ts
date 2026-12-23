/**
 * features/press/testing/conformance/hostilePaste.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY (story 15; NFR-004). The hostile PASTE corpus, a paste that goes through the real
 * editor's paste handler, and a structural detector for anything that could execute.
 *
 * LIMIT. jsdom runs no injected script and loads no image, so "nothing executed" proves little
 * alone. The proof here is structural (no executable construct reaches the DOM or the wire);
 * execution in a second browser session is the Playwright half of story 15.
 * LIFT TARGET: channels-foundation 20. Never import from app code.
 */

import { fireEvent } from '@testing-library/react'

/** Set by every payload, were it ever run. */
export const PWNED = '__pwned'
const run = `window.${PWNED}=1`
const b64 = 'PHNjcmlwdD53aW5kb3cuX19wd25lZD0xPC9zY3JpcHQ+'

/** A word every payload keeps as ordinary text, to show the paste really landed. */
export const SURVIVOR = 'Shelter'

export const HOSTILE_PASTE: ReadonlyArray<readonly [name: string, html: string]> = [
  ['Word document with script, style and conditional comments', [
    '<html xmlns:o="urn:schemas-microsoft-com:office:office"><head>',
    `<style>p.MsoNormal{width:expression(${run})}</style><script>${run}</script></head><body>`,
    `<!--[if gte mso 9]><xml><o:p></o:p></xml><script>${run}</script><![endif]-->`,
    `<p class="MsoNormal" style="mso-pagination:none" onmouseover="${run}">${SURVIVOR}`,
    '<o:p></o:p></p></body></html>',
  ].join('')],
  ['Word fake list with handlers inside it', [
    `<p class="MsoListParagraph" style="mso-list:l0 level1 lfo1" onclick="${run}">`,
    `<span style="mso-list:Ignore">\u00b7</span>${SURVIVOR}<img src=x onerror="${run}"></p>`,
  ].join('')],
  ['event handlers', [
    `<h2 onfocus="${run}" autofocus tabindex="0">${SURVIVOR}</h2>`,
    `<details open ontoggle="${run}"><summary>x</summary></details>`,
    `<table onload="${run}"><tr><td onpointerenter="${run}">cell</td></tr></table>`,
  ].join('')],
  ['javascript: links, obfuscated', [
    `<p>${SURVIVOR} <a href="javascript:${run}">a</a> <a href="JaVaScRiPt:${run}">b</a> `,
    `<a href="java&#9;script:${run}">c</a> <a href=" &#14; javascript:${run}">d</a> `,
    `<a href="vbscript:${run}">e</a></p>`,
  ].join('')],
  ['data: URIs', [
    `<p>${SURVIVOR} <a href="data:text/html;base64,${b64}">a</a></p>`,
    `<img src="data:image/svg+xml;base64,${b64}">`,
    `<object data="data:text/html;base64,${b64}"></object>`,
    `<embed src="data:text/html;base64,${b64}"><iframe src="data:text/html;base64,${b64}"></iframe>`,
  ].join('')],
  ['CSS expressions and url()', [
    `<p style="width: expression(${run}); behavior:url(#x)">${SURVIVOR}</p>`,
    `<div style="background-image:url('javascript:${run}')">x</div>`,
    '<link rel="stylesheet" href="https://evil.example/x.css">',
    '<style>@import "https://evil.example/x.css";</style>',
  ].join('')],
  ['frames, forms, meta refresh, base', [
    `<p>${SURVIVOR}</p><meta http-equiv="refresh" content="0;url=javascript:${run}">`,
    '<base href="https://evil.example/">',
    `<form action="javascript:${run}"><button formaction="javascript:${run}">go</button></form>`,
    `<iframe srcdoc="&lt;script&gt;${run}&lt;/script&gt;"></iframe>`,
  ].join('')],
  ['SVG, MathML and mutation XSS', [
    `<p>${SURVIVOR}</p><svg><script>${run}</script><a xlink:href="javascript:${run}">s</a></svg>`,
    '<math><mtext><table><mglyph><style><!--</style>',
    `<img title="--&gt;&lt;img src=1 onerror=${run}&gt;"></mglyph></table></mtext></math>`,
    `<noscript><p title="</noscript><img src=x onerror=${run}>">y</p></noscript>`,
  ].join('')],
]

/** Pastes `html` into `target` the way a browser does: a `paste` event with clipboard data. */
export function pasteHtml(target: Element, html: string): void {
  fireEvent.paste(target, {
    clipboardData: {
      types: ['text/html'],
      files: [],
      items: [],
      getData: (type: string) => (type === 'text/html' ? html : ''),
    },
  })
}

const BANNED_ELEMENTS =
  'script,iframe,frame,object,embed,style,link,meta,base,form,svg,math,noscript,template'
const URL_ATTRIBUTES = ['href', 'src', 'action', 'formaction', 'xlink:href', 'data', 'poster']

export interface DetectorOptions {
  /** No SVG at all, not even the app's icons: for author content (body, editor, saved HTML). */
  readonly strict?: boolean
  /** Permits the app's OWN images (a letterhead logo). Their attributes are still checked. */
  readonly allowImage?: (image: Element) => boolean
}

/**
 * Everything under `root` that could execute or load. `<img>` is banned too (body images are
 * media records, never body markup), except ProseMirror's own cursor separator.
 */
export function executableContent(root: Element, options: DetectorOptions = {}): string[] {
  const found: string[] = []
  for (const element of [root, ...root.querySelectorAll('*')]) {
    const tag = element.tagName.toLowerCase()
    // Outside author content the app's own decorative FontAwesome icons are permitted.
    const ownIcon = options.strict !== true
      && element.closest('svg.svg-inline--fa[aria-hidden="true"]') !== null
    if (element !== root && !ownIcon && element.matches(BANNED_ELEMENTS)) found.push(`<${tag}>`)
    if (tag === 'img' && !element.classList.contains('ProseMirror-separator')
      && options.allowImage?.(element) !== true) found.push('<img>')
    for (const { name, value } of Array.from(element.attributes)) {
      if (name.startsWith('on') || name === 'srcdoc') found.push(`${tag}[${name}]`)
      // eslint-disable-next-line no-control-regex
      const compact = value.replace(/[\u0000-\u0020]/g, '').toLowerCase()
      if (URL_ATTRIBUTES.includes(name) && /^(javascript|data|vbscript):/.test(compact)) {
        found.push(`${tag}[${name}=${compact.slice(0, 20)}]`)
      }
      if (name === 'style' && /expression\(|url\(|behavior:|@import/.test(compact)) {
        found.push(`${tag}[style]`)
      }
    }
  }
  return found
}

/** The same, for an HTML string as sent on the wire (parsed inertly). */
export function executableMarkup(html: string): string[] {
  const body = new DOMParser().parseFromString(html, 'text/html').body
  return executableContent(body, { strict: true })
}

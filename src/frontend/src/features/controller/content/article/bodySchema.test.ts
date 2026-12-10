import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/react'
import { articleExtensions, isAllowedHref, normalizeBodyHtml } from './bodySchema'
import { installProseMirrorPolyfills } from './articleTestSetup'

installProseMirrorPolyfills()

const ID = '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b'

describe('normalizeBodyHtml (the schema as the client gate)', () => {
  it('keeps every allowed node type and re-emits equivalent HTML', () => {
    const body = [
      '<h2>Heading</h2>',
      '<h3>Sub</h3>',
      '<p>Plain <strong>bold</strong> <em>italic</em><br>after break <a href="https://example.com/a">link</a></p>',
      '<ul><li><p>one</p></li><li><p>two</p></li></ul>',
      '<ol><li><p>first</p></li></ol>',
      '<blockquote class="pull-quote"><p>Quoted</p><cite>Someone</cite></blockquote>',
      `<figure data-media-id="${ID}"><figcaption>A caption</figcaption></figure>`,
      `<pulse-post data-id="${ID}"></pulse-post>`,
    ].join('')
    expect(normalizeBodyHtml(body)).toBe(body)
  })

  it('keeps a plain blockquote plain and a pull quote a pull quote', () => {
    expect(normalizeBodyHtml('<blockquote><p>x</p></blockquote>')).toBe('<blockquote><p>x</p></blockquote>')
    expect(normalizeBodyHtml('<blockquote class="evil"><p>x</p></blockquote>'))
      .toBe('<blockquote><p>x</p></blockquote>')
  })

  it('a pulse-post survives and a bare list item is wrapped like the server expects', () => {
    expect(normalizeBodyHtml(`<p>a</p><pulse-post data-id="${ID}"></pulse-post><p>b</p>`))
      .toBe(`<p>a</p><pulse-post data-id="${ID}"></pulse-post><p>b</p>`)
    expect(normalizeBodyHtml('<ul><li>bare</li></ul>')).toBe('<ul><li><p>bare</p></li></ul>')
  })

  it('drops a script with its contents, event handlers and style attributes', () => {
    const out = normalizeBodyHtml(
      '<p onclick="steal()" style="color:red">ok<script>alert(1)</script></p>'
      + '<p><img src="x" onerror="alert(2)">after</p><style>p{}</style>',
    )
    expect(out).toBe('<p>ok</p><p>after</p>')
    expect(out).not.toMatch(/script|alert|onerror|onclick|style|<img/i)
  })

  it('drops a javascript: href and any non-allowlisted attribute on a link', () => {
    const bad = normalizeBodyHtml('<p><a href="javascript:alert(1)">x</a></p>')
    expect(bad).toBe('<p>x</p>')
    const good = normalizeBodyHtml(
      '<p><a href="https://example.com" target="_blank" rel="x" class="c" title="t" onclick="y()">x</a></p>',
    )
    expect(good).toBe('<p><a href="https://example.com">x</a></p>')
  })

  it('turns a disallowed tag into its allowed text, never a tag', () => {
    expect(normalizeBodyHtml('<h1>Big</h1><h4>Small</h4><div><span>t</span></div>'))
      .toBe('<p>Big</p><p>Small</p><p>t</p>')
    expect(normalizeBodyHtml('<table><tr><td>cell</td></tr></table>')).not.toMatch(/<(table|tr|td)/)
  })

  it('refuses a figure or post without a usable id', () => {
    expect(normalizeBodyHtml('<figure data-media-id="a b"><figcaption>c</figcaption></figure>'))
      .not.toMatch(/figure/)
    expect(normalizeBodyHtml('<pulse-post data-id="&quot;&gt;&lt;x"></pulse-post>')).not.toMatch(/pulse-post/)
  })

  it('an empty document emits the empty string', () => {
    expect(normalizeBodyHtml('')).toBe('')
    expect(normalizeBodyHtml('<p></p>')).toBe('')
  })
})

describe('isAllowedHref (mirrors ChannelVocabulary.IsHostRelativePath for paths)', () => {
  it.each([
    ['https://example.com/x', true],
    ['http://example.com', true],
    ['mailto:a@b.co', true],
    ['/news/story', true],
    ['/a?next=/b', true],
    ['//evil.example', false],
    ['/redirect?to=https://evil.example', false],
    ['/a\\b', false],
    ['/\\evil.example', false],
    ['/a\u0001b', false],
    ['/a\u0085b', false],
    ['javascript:alert(1)', false],
    [' JaVaScRiPt:alert(1)', false],
    ['java\tscript:alert(1)', false],
    ['data:text/html,x', false],
    ['example.com', false],
    ['', false],
  ])('%j -> %s', (href, allowed) => {
    expect(isAllowedHref(href)).toBe(allowed)
  })
})

describe('the real DOM path (paste)', () => {
  it('pasted HTML is parsed through the schema', () => {
    const editor = new Editor({ extensions: articleExtensions(), content: '' })
    editor.view.pasteHTML('<p onclick="x()">hi<script>alert(1)</script></p><h1>t</h1>')
    expect(editor.getHTML()).not.toMatch(/script|alert|onclick/)
    expect(editor.getHTML()).toContain('hi')
    editor.destroy()
  })
})

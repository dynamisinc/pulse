import { describe, expect, it } from 'vitest'
import { cleanPastedHtml, isAllowedHref, normalizeBodyHtml } from './bodySchema'
import { installProseMirrorPolyfills } from '../testing/proseMirrorPolyfills'

installProseMirrorPolyfills()

describe('normalizeBodyHtml (the schema as the client gate, rich-tables)', () => {
  it('keeps the allowlist: headings, lists, tables, bold / italic, safe links', () => {
    const body = [
      '<h2>Heading</h2><h3>Sub</h3><h4>Minor</h4>',
      '<p>Plain <strong>bold</strong> <em>italic</em> <a href="https://example.com/a">link</a></p>',
      '<ul><li><p>one</p></li></ul><ol><li><p>first</p></li></ol>',
      '<blockquote><p>Quoted</p></blockquote>',
    ].join('')
    expect(normalizeBodyHtml(body)).toBe(body)
  })

  it('keeps a table, without the serializer\'s colgroup or inline style', () => {
    const out = normalizeBodyHtml(
      '<table><thead><tr><th>Site</th><th>Hours</th></tr></thead>'
      + '<tbody><tr><td>Rec Center</td><td colspan="1">8-8</td></tr></tbody></table>',
    )
    expect(out).toMatch(/^<table>/)
    expect(out).toContain('<th><p>Site</p></th>')
    expect(out).toContain('<td><p>Rec Center</p></td>')
    expect(out).not.toMatch(/colgroup|style=|class=|data-colwidth/)
  })

  it('drops a script with its contents, handlers, styles and images', () => {
    const out = normalizeBodyHtml(
      '<p onclick="steal()" style="color:red">ok<script>alert(1)</script></p>'
      + '<p><img src="x" onerror="alert(2)">after</p><style>p{}</style>',
    )
    expect(out).toBe('<p>ok</p><p>after</p>')
  })

  it('makes a javascript: / data: link inert and strips target, rel and class', () => {
    expect(normalizeBodyHtml('<p><a href="javascript:alert(1)">x</a></p>')).toBe('<p>x</p>')
    expect(normalizeBodyHtml('<p><a href="data:text/html,hi">x</a></p>')).toBe('<p>x</p>')
    expect(normalizeBodyHtml(
      '<p><a href="https://example.com" target="_blank" rel="x" class="c" onclick="y()">x</a></p>',
    )).toBe('<p><a href="https://example.com">x</a></p>')
  })

  it('maps Word\'s h1 / b / i like the server (h2 / strong / em); a div becomes a paragraph', () => {
    expect(normalizeBodyHtml('<h1>Big</h1><div><span>t</span></div>')).toBe('<h2>Big</h2><p>t</p>')
    expect(normalizeBodyHtml('<p><b>b</b> <i>i</i></p>')).toBe('<p><strong>b</strong> <em>i</em></p>')
  })

  it('is empty for an empty document', () => {
    expect(normalizeBodyHtml('')).toBe('')
    expect(normalizeBodyHtml('<p></p>')).toBe('')
  })
})

describe('cleanPastedHtml (Word)', () => {
  const WORD = [
    '<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p.MsoNormal{margin:0}</style></head><body>',
    '<!--StartFragment-->',
    '<p class="MsoNormal"><b>Boil water advisory</b><o:p></o:p></p>',
    '<p class="MsoListParagraphCxSpFirst" style="mso-list:l0 level1 lfo1"><![if !supportLists]>'
    + '<span style="mso-list:Ignore">\u00b7<span>&nbsp;&nbsp;</span></span><![endif]>Boil water for one minute</p>',
    '<p class="MsoListParagraphCxSpLast" style="mso-list:l0 level1 lfo1"><![if !supportLists]>'
    + '<span style="mso-list:Ignore">\u00b7<span>&nbsp;</span></span><![endif]>Use bottled water</p>',
    '<p class="MsoNormal"><span style="mso-bidi-font-size:11pt">Call <a href="javascript:evil()">here</a></span></p>',
    '<!--EndFragment--></body></html>',
  ].join('')

  it('turns Word\'s fake bullets into a real list and strips the mso noise', () => {
    const out = normalizeBodyHtml(WORD)
    expect(out).toContain('<strong>Boil water advisory</strong>')
    expect(out).toContain('<ul><li><p>Boil water for one minute</p></li><li><p>Use bottled water</p></li></ul>')
    expect(out).not.toMatch(/mso|Mso|<style|javascript|o:p|\u00b7/)
    expect(out).toContain('Call here')
  })

  it('recognises a numbered Word list', () => {
    const html = '<p class="MsoListParagraph" style="mso-list:l1 level1 lfo2"><span style="mso-list:Ignore">1.<span>&nbsp;</span></span>First</p>'
    expect(cleanPastedHtml(html)).toContain('<ol><li><p>First</p></li></ol>')
  })
})

describe('isAllowedHref', () => {
  it('allows http, https, mailto and a host-relative path only', () => {
    for (const ok of ['https://a.example/x', 'http://a.example', 'mailto:a@b.example', '/press/x']) {
      expect(isAllowedHref(ok)).toBe(true)
    }
    for (const bad of ['javascript:alert(1)', 'java\tscript:x', '//evil.example', 'data:text/html,x', 'word', '']) {
      expect(isAllowedHref(bad)).toBe(false)
    }
  })
})

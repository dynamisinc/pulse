/**
 * The release body gate (press-room story 13): the `rich-tables` allowlist as a schema.
 */
import { describe, expect, it } from 'vitest'
import { normalizeReleaseBodyHtml } from './releaseBodySchema'

describe('releaseBodySchema', () => {
  it('keeps a pasted table with its cells', () => {
    const html = normalizeReleaseBodyHtml(
      '<table><tr><th>Area</th><th>Status</th></tr><tr><td>North</td><td colspan="1">Out</td></tr></table>',
    )
    expect(html).toContain('<table')
    expect(html).toMatch(/<th[^>]*>.*Area/)
    expect(html).toMatch(/<td[^>]*>.*North/)
  })

  it('keeps h4 and a plain blockquote, and drops cite, pull-quote, styles and scripts', () => {
    const html = normalizeReleaseBodyHtml(
      '<h4>Detail</h4><blockquote class="pull-quote"><p>Said</p><cite>Who</cite></blockquote>'
      + '<p style="color:red" class="x">Hi<script>alert(1)</script></p>',
    )
    expect(html).toContain('<h4>Detail</h4>')
    expect(html).toContain('<blockquote>')
    expect(html).not.toMatch(/pull-quote|<cite|style=|class=|script/)
  })

  it('emits only rich-tables markup for a Word-style paste', () => {
    const word = '<table style="width:300pt;border-collapse:collapse" class="MsoTableGrid" border="1">'
      + '<caption>Outages</caption><colgroup><col width="120" style="width:90pt"><col width="80"></colgroup>'
      + '<thead><tr><th scope="col" align="right" style="color:red" colspan="2">Area</th></tr></thead>'
      + '<tbody><tr class="x"><td width="120" colspan="1" rowspan="1" style="padding:0;text-align:center">'
      + '<p class="MsoNormal"><span style="font-size:11pt"><b>North</b> <i>zone</i></span></p></td>'
      + '<td valign="top"><a href="https://example.com" target="_blank" onclick="x()">Info</a></td></tr></tbody>'
      + '<tfoot><tr><td>Total</td><td>1</td></tr></tfoot></table>'
    const out = normalizeReleaseBodyHtml(word)
    expect(out).toContain('<table')
    expect(out).toContain('North')
    expect(out).toContain('Outages')
    const allowedTags = new Set([
      'p', 'br', 'strong', 'em', 'ul', 'ol', 'li', 'blockquote', 'h2', 'h3', 'h4', 'a', 'table',
      'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
    ])
    const allowedAttrs: Record<string, readonly string[]> = {
      a: ['href'], th: ['colspan', 'rowspan', 'scope'], td: ['colspan', 'rowspan'],
    }
    const root = new DOMParser().parseFromString(out, 'text/html').body
    for (const element of Array.from(root.querySelectorAll('*'))) {
      const tag = element.tagName.toLowerCase()
      expect(allowedTags.has(tag), `tag <${tag}>`).toBe(true)
      for (const name of element.getAttributeNames()) {
        expect(allowedAttrs[tag]?.includes(name) ?? false, `<${tag} ${name}>`).toBe(true)
      }
    }
    expect(out).not.toMatch(/colgroup|<col|colwidth|style=/)
  })
})

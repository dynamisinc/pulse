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
})

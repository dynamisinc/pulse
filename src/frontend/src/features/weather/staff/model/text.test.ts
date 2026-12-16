/** Plain-text helpers (story 01 body policy): controls removed, block line breaks kept. */
import { describe, expect, it } from 'vitest'
import { cleanBlock, cleanLine, codePoints, measured, stripTags } from './text'

describe('plain text helpers', () => {
  it('removes control, zero-width and bidi characters from a line, including line breaks', () => {
    const dirty = `a${String.fromCharCode(0)}b${String.fromCharCode(0x200b)}c${String.fromCharCode(0x202e)}d\ne\tf`
    expect(cleanLine(dirty)).toBe('abcdef')
  })

  it('a block keeps newlines and tabs, folds CRLF, and still removes the rest', () => {
    const dirty = `one\r\ntwo${String.fromCharCode(7)}\n\tthree${String.fromCharCode(0x2028)}`
    expect(cleanBlock(dirty)).toBe('one\ntwo\n\tthree')
  })

  it('never touches angle brackets or case (the server strips tags; the headline is verbatim)', () => {
    expect(cleanLine('<b>TORNADO</b>')).toBe('<b>TORNADO</b>')
  })

  it('counts code points, not UTF-16 units', () => {
    expect(codePoints('\u{1F32A}\u{1F32A}')).toBe(2)
    expect(codePoints('abc')).toBe(3)
  })
})

describe('measuring like the server', () => {
  it('strips tags, and script/style with their contents', () => {
    expect(stripTags('a<b>b</b>c')).toBe('abc')
    expect(stripTags('x<script>alert(1)</script>y')).toBe('xy')
    expect(stripTags('x<style>p{}</style>y')).toBe('xy')
  })

  it('strips until stable, so a removal that rebuilds a tag is stripped too', () => {
    expect(stripTags('<<b>img src=x>')).toBe('')
  })

  it('keeps a bare angle bracket the server keeps', () => {
    expect(stripTags('5 < 6 and 7 > 3')).toBe('5 < 6 and 7 > 3')
  })

  it('measured() also trims', () => {
    expect(measured('  <b> </b>  ')).toBe('')
  })
})

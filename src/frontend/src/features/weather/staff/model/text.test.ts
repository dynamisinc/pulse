/** Plain-text helpers (story 01 body policy): controls removed, block line breaks kept. */
import { describe, expect, it } from 'vitest'
import { cleanBlock, cleanLine, codePoints } from './text'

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

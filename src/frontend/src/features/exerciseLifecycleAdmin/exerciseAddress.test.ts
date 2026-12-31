import { describe, expect, it } from 'vitest'
import { isSiteUrl, previewAddressName, toAddressName } from './exerciseAddress'

describe('previewAddressName mirrors the server slug (#679)', () => {
  it.each([
    ['Riverbend Flood TTX', 'riverbend-flood-ttx'],
    ['  «Flood» 2027!  ', 'flood-2027'],
    ['Ab', null],
    ['Überflutung', 'berflutung'],
    ['日本', null],
    [`${'a'.repeat(39)} b`, 'a'.repeat(39)],
  ])('%s -> %s', (name, expected) => {
    expect(previewAddressName(name)).toBe(expected)
  })
})

describe('toAddressName', () => {
  it.each([
    ['Flood', 'flood'],
    ['https://flood.pulse.example.com/', 'flood'],
    ['flood.evil.example', 'flood.evil.example'],
    ['', ''],
  ])('%s -> %s', (typed, expected) => {
    expect(toAddressName(typed, 'pulse.example.com')).toBe(expected)
  })
})

describe('isSiteUrl', () => {
  it('accepts https only', () => {
    expect(isSiteUrl('https://flood.pulse.example.com')).toBe(true)
    expect(isSiteUrl('http://flood.pulse.example.com')).toBe(false)
    expect(isSiteUrl('javascript:alert(1)')).toBe(false)
    expect(isSiteUrl('flood')).toBe(false)
  })
})

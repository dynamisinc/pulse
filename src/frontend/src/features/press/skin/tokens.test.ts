/** Story 09 AC "Skin": the final `wire-room` tokens replace the stub and clear AA. */
import { describe, expect, it } from 'vitest'
import { AA_BODY, contrastRatio, finalizeSkinTokens, mergeSkinTokens } from '@/features/channels/skin'
import { PRESS_SKIN_EXTENSION, WIRE_ROOM_TOKENS } from '.'
import { LETTERHEAD_EXT_KEYS } from '../contract/vocabulary'

describe('the wire-room skin', () => {
  it('is registered in place of the stub', () => {
    expect(mergeSkinTokens('wire-room').tokens).toEqual(WIRE_ROOM_TOKENS)
  })

  it('has AA text and link contrast, untouched by the floor', () => {
    const { palette } = WIRE_ROOM_TOKENS
    for (const ground of [palette.bg, palette.surface]) {
      for (const ink of [palette.text, palette.link, palette.accent]) {
        expect(contrastRatio(ink, ground)).toBeGreaterThanOrEqual(AA_BODY)
      }
    }
    expect(finalizeSkinTokens(WIRE_ROOM_TOKENS, 'wire-room').palette).toEqual(palette)
  })

  it('declares every letterhead key and keeps an org override', () => {
    expect(Object.keys(PRESS_SKIN_EXTENSION.keys)).toEqual([...LETTERHEAD_EXT_KEYS])
    const merged = mergeSkinTokens('wire-room', {
      ext: { press: { letterheadAddress: '1 Main', nope: 'x' } },
    })
    expect(finalizeSkinTokens(merged.tokens, 'wire-room').ext?.press)
      .toEqual({ letterheadAddress: '1 Main' })
  })
})

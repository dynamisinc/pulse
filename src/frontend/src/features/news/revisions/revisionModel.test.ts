/**
 * Story 08: the pure model. Only corrections show; chronological and fixed; skin words with
 * neutral defaults; "new" correction numbers for the one-time announcement.
 */
import { describe, expect, it } from 'vitest'
import { NEUTRAL_SKIN_TOKENS, type ContentRevisionDto, type OutletSkinTokens } from '@/features/channels'
import {
  correctionLabel,
  correctionsOf,
  newCorrectionNumbers,
  noteText,
  tombstoneLabel,
  tombstoneNotice,
} from './revisionModel'

const rev = (
  number: number,
  kind: ContentRevisionDto['kind'],
  scenarioTime: string,
  note: string | null = 'n',
): ContentRevisionDto => ({ number, kind, scenarioTime, note })

const withNews = (news: Record<string, string>): OutletSkinTokens => ({
  ...NEUTRAL_SKIN_TOKENS,
  ext: { news },
})

describe('correctionsOf', () => {
  it('keeps only corrections (an update is the stamp, not a note)', () => {
    const out = correctionsOf({
      revisions: [rev(1, 'update', '2026-12-02T15:00:00Z'), rev(2, 'correction', '2026-12-02T15:10:00Z')],
    })
    expect(out.map(r => r.number)).toEqual([2])
  })

  it('is ordered by revision number regardless of array order', () => {
    const out = correctionsOf({
      revisions: [
        rev(3, 'correction', '2026-12-02T15:30:00Z'),
        rev(2, 'correction', '2026-12-02T15:10:00Z'),
        rev(4, 'correction', '2026-12-02T15:10:00Z'),
      ],
    })
    expect(out.map(r => r.number)).toEqual([2, 3, 4])
  })

  it('a later correction with an EARLIER scenario time (rewound clock) stays later', () => {
    const out = correctionsOf({
      revisions: [
        rev(2, 'correction', '2026-12-02T14:00:00Z'),
        rev(1, 'correction', '2026-12-02T15:00:00Z'),
      ],
    })
    expect(out.map(r => r.number)).toEqual([1, 2])
  })

  it('does not mutate the item', () => {
    const revisions = [rev(2, 'correction', '2026-12-02T15:30:00Z'), rev(1, 'correction', '2026-12-02T15:00:00Z')]
    correctionsOf({ revisions })
    expect(revisions.map(r => r.number)).toEqual([2, 1])
  })
})

describe('skin words', () => {
  it('fall back to neutral defaults, and blank means the default', () => {
    expect(correctionLabel(NEUTRAL_SKIN_TOKENS)).toBe('Correction')
    expect(tombstoneNotice(NEUTRAL_SKIN_TOKENS)).toBe('This story has been withdrawn.')
    expect(tombstoneLabel(NEUTRAL_SKIN_TOKENS)).toBe('Retracted')
    expect(correctionLabel(withNews({ correctionLabel: '   ' }))).toBe('Correction')
  })

  it('use the skin string, trimmed', () => {
    const skin = withNews({ correctionLabel: " Editor's note ", tombstoneNotice: 'Gone.', tombstoneLabel: 'Pulled' })
    expect(correctionLabel(skin)).toBe("Editor's note")
    expect(tombstoneNotice(skin)).toBe('Gone.')
    expect(tombstoneLabel(skin)).toBe('Pulled')
  })
})

describe('noteText and newCorrectionNumbers', () => {
  it('blank or null notes are null', () => {
    expect(noteText(rev(1, 'correction', 'x', null))).toBeNull()
    expect(noteText(rev(1, 'correction', 'x', '  \n '))).toBeNull()
    expect(noteText(rev(1, 'correction', 'x', ' hi '))).toBe('hi')
  })

  it('reports only numbers not yet seen', () => {
    const list = [rev(1, 'correction', 'a'), rev(2, 'correction', 'b')]
    expect(newCorrectionNumbers(list, new Set([1]))).toEqual([2])
    expect(newCorrectionNumbers(list, new Set([1, 2]))).toEqual([])
  })
})

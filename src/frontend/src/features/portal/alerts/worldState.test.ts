/**
 * Story 13: the pure world state and its palette. The computed AA sweep over all four
 * states covers every text/background pair the frame can change (text, link, accent and
 * breaking on page and surface), for the default skin and for brand overrides.
 */
import { describe, expect, it } from 'vitest'
import {
  AA_BODY,
  SKIN_CSS_VARS,
  contrastRatio,
  finalizeSkinTokens,
  mergeSkinTokens,
  type OutletSkinTokens,
} from '@/features/channels'
import type { Alert } from '@/features/participant-shell/components/AlertBar/alertTypes'
import { PORTAL_SKIN_KEY, portalTokens } from '../skin'
import {
  PORTAL_WORLD_STATES,
  WORLD_RULE_VAR,
  WORLD_STATE_VARS,
  worldStateFor,
  worldStateVars,
} from './worldState'

function alert(severity: Alert['severity'], id: string = severity): Alert {
  return { id, severity, message: 'm', scenarioTime: '2026-12-02T14:00:00Z' }
}

describe('worldStateFor', () => {
  it.each([
    ['nothing', [], 'normal'],
    ['info', [alert('info')], 'info'],
    ['advisory over info', [alert('info'), alert('advisory')], 'advisory'],
    ['emergency wherever it sits', [alert('info'), alert('emergency'), alert('advisory')],
      'emergency'],
  ] as const)('%s', (_label, alerts, expected) => {
    expect(worldStateFor(alerts)).toBe(expected)
  })
})

const BRANDS: readonly (readonly [string, OutletSkinTokens])[] = [
  ['the default portal skin', portalTokens],
  ...[
    ['a warm cream brand', { bg: '#fdf6e3', surface: '#f5ecd2', text: '#3b2f1e' }],
    ['a dark brand', {
      bg: '#10131a', surface: '#1b202b', text: '#eef1f6', link: '#9cc3ff',
      accent: '#7fb0ff', breaking: '#ff7a86',
    }],
    ['a brand with barely-AA text', { text: '#767676' }],
  ].map(([label, palette]) => [
    label as string,
    // Finalized, as `useSkin()` publishes it (F13's AA floor applied).
    finalizeSkinTokens(
      mergeSkinTokens(PORTAL_SKIN_KEY, { palette: palette as Record<string, string> }).tokens,
      PORTAL_SKIN_KEY,
    ),
  ] as const),
]

describe.each(BRANDS)('worldStateVars contrast: %s (NFR-001)', (_label, tokens) => {
  const { text, link, accent, breaking, bg, surface } = tokens.palette

  it.each(PORTAL_WORLD_STATES)('every text pair holds in the %s state', state => {
    const vars = worldStateVars(tokens, state)
    for (const [name, base] of [[SKIN_CSS_VARS.bg, bg], [SKIN_CSS_VARS.surface, surface]]) {
      const painted = vars[name ?? ''] ?? base ?? ''
      for (const fg of [text, link, accent, breaking]) {
        // AA where the skin itself is AA; never worse than the skin where it is below.
        const floor = Math.min(contrastRatio(fg, base ?? ''), AA_BODY)
        expect(contrastRatio(fg, painted)).toBeGreaterThanOrEqual(floor)
      }
      expect(contrastRatio(text, painted)).toBeGreaterThanOrEqual(AA_BODY)
      expect(contrastRatio(link, painted)).toBeGreaterThanOrEqual(AA_BODY)
    }
  })
})

describe('worldStateVars: the bounded set', () => {
  it('sets nothing when normal', () => {
    expect(worldStateVars(portalTokens, 'normal')).toEqual({})
  })

  it.each(['info', 'advisory', 'emergency'] as const)('%s sets only the three variables', state => {
    expect(Object.keys(worldStateVars(portalTokens, state)).sort())
      .toEqual([...WORLD_STATE_VARS].sort())
  })

  it('cools the page further for a higher severity, with its own rule colour', () => {
    const states = ['info', 'advisory', 'emergency'] as const
    const distance = states.map(state => contrastRatio(
      worldStateVars(portalTokens, state)[SKIN_CSS_VARS.bg] ?? '', portalTokens.palette.bg,
    ))
    expect(distance[0]).toBeGreaterThan(1)
    expect(distance[1]).toBeGreaterThan(distance[0] ?? 0)
    expect(distance[2]).toBeGreaterThan(distance[1] ?? 0)
    expect(new Set(states.map(s => worldStateVars(portalTokens, s)[WORLD_RULE_VAR])).size).toBe(3)
  })
})

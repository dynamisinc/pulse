/**
 * features/press/skin/tokens.ts
 * ---------------------------------------------------------------------------
 * The FINAL `wire-room` skin (press-room story 09; FU-1, D4): the institutional letterhead look
 * of a municipal newsroom. Serif headlines and body on white paper over a warm grey desk, navy
 * ink, thin rules, no rail, no clutter, no "breaking" label. System font stacks only (no font
 * files). Every contrast pair is AA (tokens.test.ts pins it).
 *
 * `skin/index.ts` registers it, replacing channels story 13's stub. Per-org looks come from the
 * newsroom outlet's `skinOverrides` (palette, type, and the `ext.press` letterhead keys).
 *
 * World: participant. Pure data.
 */

import type { OutletSkinTokens } from '@/features/channels/skin'

export const WIRE_ROOM_SKIN_KEY = 'wire-room'

const SERIF = "Georgia, 'Times New Roman', serif"
const SANS = "system-ui, 'Segoe UI', sans-serif"

export const WIRE_ROOM_TOKENS: OutletSkinTokens = {
  schemaVersion: 1,
  type: {
    mastheadFamily: SERIF,
    hedFamily: SERIF,
    dekFamily: SERIF,
    bodyFamily: SERIF,
    kickerFamily: SANS,
    hedCase: 'none',
  },
  palette: {
    accent: '#1f3a5f',
    link: '#1d4e89',
    bg: '#ffffff',
    surface: '#eceae3',
    text: '#1f2933',
    rule: '#c4c0b4',
    breaking: '#8a1c1c',
  },
  density: { spacingScale: 1, ruleWeight: 1, radius: 2 },
  media: { cropAggression: 'low', captionStyle: 'italic-serif', playerTint: '#1f2933' },
  breaking: { style: 'slug', vocabulary: '' },
  byline: { format: '{name}' },
  dateline: { format: 'standard' },
  layout: { rail: false, homeLead: 'list-lead' },
}

/**
 * features/portal/alerts/worldState.ts
 * ---------------------------------------------------------------------------
 * The portal's world state and its mood palette (exercise-portal story 13,
 * #777; PRT-010/011, NFR-001, D2-004 as amended by conflict C-2). Pure.
 *
 *  - STATE: `normal`, or the highest severity in the active alert set.
 *  - MOOD: a BOUNDED set of CSS custom properties ({@link WORLD_STATE_VARS}):
 *    the skin's page and surface colours mixed toward a cool slate, and the
 *    colour of the frame's masthead under-rule. No words: the platform adds no
 *    BREAKING chrome inside a channel (C-2, FC-9.5). The message is the shell
 *    bar's (icon + label + text) and the lead story's own authored kicker.
 *  - BRAND: the tint is computed from the finalized skin tokens, so an
 *    exercise override keeps its own colours. A tint never takes a text pair
 *    below the contrast the skin had (up to 4.5:1): it is halved, then dropped.
 *
 * World: participant. No COBRA, no MUI.
 */

import { AA_BODY, SKIN_CSS_VARS, contrastRatio, type OutletSkinTokens } from '@/features/channels'
import type {
  Alert,
  AlertSeverity,
} from '@/features/participant-shell/components/AlertBar/alertTypes'

export type PortalWorldState = 'normal' | AlertSeverity

export const PORTAL_WORLD_STATES: readonly PortalWorldState[] = [
  'normal',
  'info',
  'advisory',
  'emergency',
]

const RANK: Record<PortalWorldState, number> = { normal: 0, info: 1, advisory: 2, emergency: 3 }

/** The highest active severity, or `normal`. Does not depend on the set's order. */
export function worldStateFor(alerts: readonly Alert[]): PortalWorldState {
  return alerts.reduce<PortalWorldState>(
    (highest, alert) => (RANK[alert.severity] > RANK[highest] ? alert.severity : highest),
    'normal',
  )
}

/** The frame's masthead under-rule colour variable. */
export const WORLD_RULE_VAR = '--pulse-portal-world-rule'

/** Every custom property the mood may set. Nothing else changes with the state. */
export const WORLD_STATE_VARS: readonly string[] = [
  SKIN_CSS_VARS.bg,
  SKIN_CSS_VARS.surface,
  WORLD_RULE_VAR,
]

/** The cool slate the page leans toward while an alert is active (D2-004). */
const COOL_TINT = '#2f5c96'

/** How far the page leans, and the under-rule colour (the shell bar's severity hues). */
const MOOD: Record<AlertSeverity, { readonly tint: number; readonly rule: string }> = {
  info: { tint: 0.03, rule: '#3d6a96' },
  advisory: { tint: 0.06, rule: '#8a5a00' },
  emergency: { tint: 0.11, rule: '#b3261e' },
}

const HEX6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i
const HEX3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i

function channels(color: string): readonly number[] | null {
  const short = HEX3.exec(color)
  const match = short ?? HEX6.exec(color)
  if (match === null) return null
  return match.slice(1).map(part => parseInt(short ? `${part}${part}` : part, 16))
}

/** `base` mixed `amount` (0..1) of the way to `tint`, as `#rrggbb`; `null` if unparseable. */
function mix(base: string, tint: string, amount: number): string | null {
  const from = channels(base)
  const to = channels(tint)
  if (from === null || to === null) return null
  const mixed = from.map((value, i) => Math.round(value + ((to[i] ?? value) - value) * amount))
  return `#${mixed.map(value => value.toString(16).padStart(2, '0')).join('')}`
}

/** `base` tinted as far as its text pairs allow, or `null` to leave it alone. */
function tinted(base: string, foregrounds: readonly string[], amount: number): string | null {
  for (const step of [amount, amount / 2]) {
    const candidate = mix(base, COOL_TINT, step)
    const legible = candidate !== null && foregrounds.every(
      fg => contrastRatio(fg, candidate) >= Math.min(contrastRatio(fg, base), AA_BODY),
    )
    if (legible) return candidate
  }
  return null
}

/** The custom properties `state` sets over `tokens`. `normal` sets none. */
export function worldStateVars(
  tokens: OutletSkinTokens,
  state: PortalWorldState,
): Readonly<Record<string, string>> {
  if (state === 'normal') return {}
  const { text, link, accent, breaking, bg, surface } = tokens.palette
  const foregrounds = [text, link, accent, breaking]
  const mood = MOOD[state]
  const pageBg = tinted(bg, foregrounds, mood.tint)
  const pageSurface = tinted(surface, foregrounds, mood.tint)
  return {
    ...(pageBg === null ? {} : { [SKIN_CSS_VARS.bg]: pageBg }),
    ...(pageSurface === null ? {} : { [SKIN_CSS_VARS.surface]: pageSurface }),
    [WORLD_RULE_VAR]: mood.rule,
  }
}

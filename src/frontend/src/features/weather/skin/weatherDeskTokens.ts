/**
 * features/weather/skin/weatherDeskTokens.ts
 * ---------------------------------------------------------------------------
 * The final `weather-desk` skin token file (weather-source story 06; FC-3b, D4-009). It replaces
 * F13's stub (`features/channels/skin/tokens/weather-desk.ts`) through `registerSkinTokens`
 * (see `./index.ts`); no F13 file is edited.
 *
 * Register: institutional and plain, a government data site (D4 Part B), not a consumer app and
 * not enterprise chrome. Deep-navy band over a white page with a cool-grey surface; a plain sans
 * for chrome; a monospace stack for product text. Values come from the D4 mockup's Weather Desk
 * tab (`#112e51` band, `#1b2733` text, `#f0f3f6` surface, `#d6dbe0` rule).
 *
 * SEVERITY (`ext.weather`): warning `#8b0000` and watch `#2e6b4f` are D4-009's AA-adjusted hues.
 * The ADVISORY hue is NOT settled in the design docs (Q-27): this file uses the documented
 * default, the proposed AA amber `#8a4b00` with the info-circle icon, pending design confirmation.
 * Story 07's `severity.ts` carries the same three defaults.
 *
 * TYPE. The token set has five family slots and no "product text" slot, so: `mastheadFamily`,
 * `hedFamily`, `bodyFamily`, `kickerFamily` are the plain-sans CHROME stack, and `dekFamily` is
 * the MONOSPACE stack (the weather channel has no dek; the slot carries the monospace stack as
 * the skin's single token-level declaration of it). `ProductText` (story 07) still sets its own
 * identical monospace stack, which is why it needs no token. No webfont is shipped: Public Sans
 * (the mockup's face) is named first so a visitor who has it gets it, and every stack falls
 * through to system faces (no third-party host, Out of Scope).
 *
 * Every text/background pair here is AA (pinned by `weatherDeskTokens.test.ts`); a failing pair
 * is fixed by tuning the token, never by exempting it.
 *
 * World: participant. Data only.
 */

import type { OutletSkinTokens } from '@/features/channels'

export const WEATHER_DESK_SKIN_KEY = 'weather-desk'

/** Severity hues (D4-009; advisory per Q-27's documented default). */
export const WEATHER_WARNING_HUE = '#8b0000'
export const WEATHER_WATCH_HUE = '#2e6b4f'
export const WEATHER_ADVISORY_HUE = '#8a4b00'

/** The masthead band. */
export const WEATHER_NAVY = '#112e51'

const SANS = "'Public Sans', system-ui, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
const MONO = "ui-monospace, 'SFMono-Regular', Menlo, Consolas, 'Liberation Mono', monospace"

export const weatherDeskTokens: OutletSkinTokens = {
  schemaVersion: 1,
  type: {
    mastheadFamily: SANS,
    hedFamily: SANS,
    dekFamily: MONO,
    bodyFamily: SANS,
    kickerFamily: SANS,
    hedCase: 'none',
  },
  palette: {
    accent: WEATHER_NAVY,
    link: '#0b4f8f',
    bg: '#ffffff',
    surface: '#f0f3f6',
    text: '#1b2733',
    rule: '#d6dbe0',
    // Unused by weather (no breaking treatment); held at the warning hue so a stray read is
    // still a severity colour, and it clears the same 3:1 floor.
    breaking: WEATHER_WARNING_HUE,
  },
  density: { spacingScale: 1, ruleWeight: 1, radius: 3 },
  media: { cropAggression: 'low', captionStyle: 'plain', playerTint: WEATHER_NAVY },
  breaking: { style: 'rule', vocabulary: '' },
  byline: { format: '{name}' },
  dateline: { format: 'compact' },
  layout: { rail: true, homeLead: 'list-lead' },
  ext: {
    weather: {
      warning: WEATHER_WARNING_HUE,
      watch: WEATHER_WATCH_HUE,
      advisory: WEATHER_ADVISORY_HUE,
      warningIcon: 'triangle-exclamation',
      watchIcon: 'eye',
      advisoryIcon: 'circle-info',
      mastheadFill: WEATHER_NAVY,
    },
  },
}

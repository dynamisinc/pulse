/**
 * features/weather/skin/weatherExtension.ts
 * ---------------------------------------------------------------------------
 * The ONE `ext.weather` schema (weather-source story 06, FU-4 / FC-8a). F13's registry errors on a
 * second, different schema for a namespace, so every weather story declares its `ext.weather` keys
 * HERE and nothing else calls `registerSkinExtension('weather', ...)`. An identical re-registration
 * is a no-op, so importing this module from several places is safe.
 *
 * Keys (all flat, per F03's `ext` rules):
 * - `warning`, `watch`, `advisory`: the severity hues (colour). Story 07's `severity.ts` reads
 *   them from the finalized skin (and falls back to the same defaults when no skin is mounted).
 *   Each is a FILL carrying white text (the chip), so the token file pins it at 4.5:1 against
 *   white; the schema's own check is the large/UI-mark 3:1 against the page `bg` (WCAG 1.4.11).
 * - `warningIcon`, `watchIcon`, `advisoryIcon`: the FontAwesome icon NAME for each severity. An
 *   enum, never a path or markup, so a skin override can only choose from the sanctioned set.
 *   Severity is never colour-only: icon + word + hue always render together.
 * - `mastheadFill`: the masthead band colour (a fill, 3:1 on `bg`). Text on it is black or white
 *   via F13's `onColor`, never a token.
 *
 * `breaking.vocabulary` is deliberately unused: weather never says "breaking".
 *
 * World: participant. Data only.
 */

import { registerSkinExtension, type SkinExtensionSchema } from '@/features/channels'

/** The sanctioned severity icon names (FontAwesome free-solid, without the `fa` prefix). */
export const WEATHER_SEVERITY_ICON_NAMES = ['triangle-exclamation', 'eye', 'circle-info'] as const

export const WEATHER_SKIN_EXTENSION: SkinExtensionSchema = {
  keys: {
    warning: { type: 'color', against: 'bg', large: true },
    watch: { type: 'color', against: 'bg', large: true },
    advisory: { type: 'color', against: 'bg', large: true },
    warningIcon: { type: 'enum', values: WEATHER_SEVERITY_ICON_NAMES },
    watchIcon: { type: 'enum', values: WEATHER_SEVERITY_ICON_NAMES },
    advisoryIcon: { type: 'enum', values: WEATHER_SEVERITY_ICON_NAMES },
    mastheadFill: { type: 'color', against: 'bg', large: true },
  },
}

registerSkinExtension('weather', WEATHER_SKIN_EXTENSION)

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
 *   Each is a FILL carrying white text (the chip) and may also be used as TEXT, so the schema
 *   checks it at the body-text 4.5:1 against BOTH the page `bg` and the `surface`; an override
 *   below either is clamped.
 * - `mastheadFill`: the masthead band colour (a fill, 3:1 on `bg`). Text on it is black or white
 *   via F13's `onColor`, never a token.
 *
 * NO ICON KEYS, on purpose: `components/product/severity.ts` OWNS the severity icon set (icon +
 * word + hue always render together; severity is never colour-only). A skin must not be able to
 * swap a severity's icon: the icons are a training signal participants learn.
 *
 * `breaking.vocabulary` is deliberately unused: weather never says "breaking".
 *
 * World: participant. Data only.
 */

import { registerSkinExtension, type SkinExtensionSchema } from '@/features/channels'

export const WEATHER_SKIN_EXTENSION: SkinExtensionSchema = {
  keys: {
    warning: { type: 'color', against: ['bg', 'surface'] },
    watch: { type: 'color', against: ['bg', 'surface'] },
    advisory: { type: 'color', against: ['bg', 'surface'] },
    mastheadFill: { type: 'color', against: 'bg', large: true },
  },
}

registerSkinExtension('weather', WEATHER_SKIN_EXTENSION)

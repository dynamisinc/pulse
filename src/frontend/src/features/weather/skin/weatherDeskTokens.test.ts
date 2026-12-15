/**
 * weather story 06 AC "Skin tokens (FC-3b)": the final `weather-desk` token file and the
 * `ext.weather` schema. A failing pair is fixed by tuning the token, never by exempting it.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  AA_BODY,
  AA_LARGE,
  CONTRAST_PAIRS,
  contrastRatio,
  getSkinTokens,
  finalizeSkinTokens,
  mergeSkinTokens,
  onColor,
  outletSkinTokensSchema,
} from '@/features/channels'
import { getSkinExtension, isStubSkin } from '@/features/channels/skin/registry'
import { resetSkinReportsForTests } from '@/features/channels/skin/report'
import { WEATHER_SEVERITY } from '../components/product'
import './index'
import {
  WEATHER_ADVISORY_HUE,
  WEATHER_DESK_SKIN_KEY,
  WEATHER_NAVY,
  WEATHER_WARNING_HUE,
  WEATHER_WATCH_HUE,
  weatherDeskTokens as tokens,
} from './weatherDeskTokens'
import { WEATHER_SKIN_EXTENSION } from './weatherExtension'

const ext = tokens.ext?.weather ?? {}
const WHITE = '#ffffff'

beforeEach(() => resetSkinReportsForTests())

describe('weather-desk token file', () => {
  it('passes the strict OutletSkinTokens schema (v1), no clutter', () => {
    expect(outletSkinTokensSchema.safeParse(tokens).success).toBe(true)
    expect('clutter' in tokens).toBe(false)
    expect(WEATHER_DESK_SKIN_KEY).toBe('weather-desk')
  })

  it('replaces F13\'s stub in the registry, with the ext.weather schema declared', () => {
    expect(isStubSkin('weather-desk')).toBe(false)
    expect(getSkinTokens('weather-desk')).toEqual(tokens)
    expect(getSkinExtension('weather')).toEqual(WEATHER_SKIN_EXTENSION)
  })

  it('carries the D4-009 AA-adjusted severity hues; advisory is the documented default (Q-27)', () => {
    expect(ext.warning).toBe('#8b0000')
    expect(ext.watch).toBe('#2e6b4f')
    expect(ext.advisory).toBe('#8a4b00')
    expect([WEATHER_WARNING_HUE, WEATHER_WATCH_HUE, WEATHER_ADVISORY_HUE])
      .toEqual(['#8b0000', '#2e6b4f', '#8a4b00'])
  })

  it('has a neutral institutional ground and no breaking vocabulary', () => {
    expect(tokens.palette.bg).toBe('#ffffff')
    expect(tokens.palette.surface).toBe('#f0f3f6')
    expect(tokens.breaking.vocabulary).toBe('')
    expect(tokens.layout.rail).toBe(true)
  })

  it('uses a plain sans for every family slot; ProductText owns the monospace stack', () => {
    const { mastheadFamily, hedFamily, bodyFamily, kickerFamily, dekFamily } = tokens.type
    for (const stack of [mastheadFamily, hedFamily, bodyFamily, kickerFamily]) {
      expect(stack.split(',').at(-1)?.trim()).toBe('sans-serif')
      expect(stack).not.toMatch(/serif'|Georgia|Times/)
    }
    // Monospace is ProductText's own (Q7), never a token: a dek in the staff preview stays sans.
    expect(dekFamily.split(',').at(-1)?.trim()).toBe('sans-serif')
    expect(JSON.stringify(tokens.type)).not.toMatch(/mono/i)
  })

  it('names no third-party font host and no real agency identifier (fictional identity)', () => {
    const json = JSON.stringify(tokens)
    expect(json).not.toMatch(/googleapis|gstatic|typekit|bunny|https?:/i)
    expect(json).not.toMatch(/\bNWS\b|NOAA|National Weather|\bWFO\b/i)
  })

  it('has no icon keys: severity.ts owns the icon set and a skin cannot swap it', () => {
    expect(Object.keys(ext).some(key => /icon/i.test(key))).toBe(false)
    expect(Object.keys(WEATHER_SKIN_EXTENSION.keys).some(key => /icon/i.test(key))).toBe(false)
    for (const type of ['warning', 'watch', 'advisory'] as const) {
      expect(WEATHER_SEVERITY[type].icon.iconName).toBeTruthy()
    }
  })

  it('declares every ext.weather key it uses, with matching types', () => {
    for (const [key, value] of Object.entries(ext)) {
      const spec = WEATHER_SKIN_EXTENSION.keys[key]
      expect(spec, `ext.weather.${key}`).toBeDefined()
      if (spec?.type === 'color') expect(value).toMatch(/^#[0-9a-f]{6}$/i)
    }
    expect(Object.keys(WEATHER_SKIN_EXTENSION.keys).sort()).toEqual(Object.keys(ext).sort())
  })
})

describe('weather-desk a11y floor (NFR-001)', () => {
  it.each(CONTRAST_PAIRS.map(p => [p.fg, p.bg, p.min] as const))(
    'palette %s on %s meets %s:1',
    (fg, bg, min) => {
      expect(contrastRatio(tokens.palette[fg], tokens.palette[bg])).toBeGreaterThanOrEqual(min)
    },
  )

  it('keeps the pinned numbers (documented in the story report)', () => {
    const r = (a: string, b: string) => Number(contrastRatio(a, b).toFixed(2))
    expect(r(tokens.palette.text, tokens.palette.bg)).toBe(15.17)
    expect(r(tokens.palette.text, tokens.palette.surface)).toBe(13.62)
    expect(tokens.palette.link).toBe('#1a4480')
    expect(r(tokens.palette.link, tokens.palette.bg)).toBe(9.62)
    expect(r(tokens.palette.link, tokens.palette.surface)).toBe(8.64)
    expect(r(WEATHER_NAVY, WHITE)).toBe(13.69)
    expect(r(WEATHER_WARNING_HUE, WHITE)).toBe(10.01)
    expect(r(WEATHER_WATCH_HUE, WHITE)).toBe(6.3)
    expect(r(WEATHER_ADVISORY_HUE, WHITE)).toBe(6.8)
  })

  it.each([
    ['warning', WEATHER_WARNING_HUE],
    ['watch', WEATHER_WATCH_HUE],
    ['advisory', WEATHER_ADVISORY_HUE],
  ])('severity hue %s: white chip text >= 4.5:1, and >= 3:1 on both grounds', (_name, hue) => {
    expect(onColor(hue)).toBe(WHITE)
    expect(contrastRatio(WHITE, hue)).toBeGreaterThanOrEqual(AA_BODY)
    expect(contrastRatio(hue, tokens.palette.bg)).toBeGreaterThanOrEqual(AA_LARGE)
    expect(contrastRatio(hue, tokens.palette.surface)).toBeGreaterThanOrEqual(AA_LARGE)
    // As TEXT on the grounds (a hue used for a word, not just a fill) it is body-size AA too.
    expect(contrastRatio(hue, tokens.palette.bg)).toBeGreaterThanOrEqual(AA_BODY)
    expect(contrastRatio(hue, tokens.palette.surface)).toBeGreaterThanOrEqual(AA_BODY)
  })

  it('masthead band: text on it (derived black/white) is AA, the band is a 3:1 fill on bg', () => {
    const fill = String(ext.mastheadFill)
    expect(contrastRatio(onColor(fill), fill)).toBeGreaterThanOrEqual(AA_BODY)
    expect(contrastRatio(fill, tokens.palette.bg)).toBeGreaterThanOrEqual(AA_LARGE)
  })
})

describe('overrides are validated against the schema', () => {
  it('a valid ext.weather override is kept', () => {
    const merged = mergeSkinTokens('weather-desk', { ext: { weather: { watch: '#1f5c3f' } } })
    const finalized = finalizeSkinTokens(merged.tokens, merged.skinKey)
    expect(finalized.ext?.weather?.watch).toBe('#1f5c3f')
  })

  it('a hue override is checked on the surface too: #767676 (4.54 on the page, 4.08 on the surface) is clamped', () => {
    const merged = mergeSkinTokens('weather-desk', { ext: { weather: { watch: '#767676' } } })
    expect(finalizeSkinTokens(merged.tokens, merged.skinKey).ext?.weather?.watch).not.toBe('#767676')
  })

  it('a hue override clearing 4.5:1 on both grounds (#595959, 6.29 on the surface) is kept', () => {
    const merged = mergeSkinTokens('weather-desk', { ext: { weather: { watch: '#595959' } } })
    expect(finalizeSkinTokens(merged.tokens, merged.skinKey).ext?.weather?.watch).toBe('#595959')
  })

  it.each(['#ffff00', '#e05050'])(
    'a severity hue override %s below 4.5:1 on the page is clamped (hues may be used as text)',
    hue => {
      const merged = mergeSkinTokens('weather-desk', { ext: { weather: { warning: hue } } })
      const finalized = finalizeSkinTokens(merged.tokens, merged.skinKey)
      expect(finalized.ext?.weather?.warning).not.toBe(hue)
    },
  )

  it('the tagline tint (on-band text at 80%) stays AA on the band', () => {
    const blended = '#cfd5dc' // 0.8 * white + 0.2 * #112e51
    expect(contrastRatio(blended, WEATHER_NAVY)).toBeGreaterThanOrEqual(7)
  })

  it('an unknown ext.weather key and an icon key (not in the schema) are dropped', () => {
    const merged = mergeSkinTokens('weather-desk', {
      ext: { weather: { sparkle: '#123456', warningIcon: 'eye' } },
    })
    const finalized = finalizeSkinTokens(merged.tokens, merged.skinKey)
    expect(finalized.ext?.weather?.sparkle).toBeUndefined()
    expect(finalized.ext?.weather?.warningIcon).toBeUndefined()
  })

  it('a structurally invalid token file is rejected by the schema', () => {
    expect(outletSkinTokensSchema.safeParse({
      ...tokens, palette: { ...tokens.palette, accent: 'navy' },
    }).success).toBe(false)
    expect(outletSkinTokensSchema.safeParse({ ...tokens, surprise: true }).success).toBe(false)
  })
})

/**
 * Story 18 (#782): rules over `kiosk/frame/` read off disk. jsdom does no layout, so the
 * viewport matrix checks the type sizes the CSS resolves to and the rules that stop clipping and
 * scrolling; it cannot measure a rendered screen.
 */
import { describe, expect, it } from 'vitest'
import { readSrcFile } from '@/test/readSource'
import { extractImportSpecifiers, FORBIDDEN_SPECIFIER_PATTERNS } from '@/test/twoWorlds'
import { KIOSK_COLORS, KIOSK_TYPE } from './kioskTokens'

const SOURCES = import.meta.glob(['./**/*.{ts,tsx}', '!./**/*.test.{ts,tsx}'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

const CSS = readSrcFile('features/portal/kiosk/frame/kiosk.module.css')

const code = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

const rule = (selector: string) => {
  const body = code(CSS).split('}').map(part => part.split('{'))
    .find(([head]) => head?.trim() === selector)?.[1]
  if (body === undefined) throw new Error(`no rule ${selector}`)
  return body
}

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map(at => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

const contrast = (a: string, b: string) => {
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** Resolves `max(Npx, Mvw)` at a viewport width. */
function px(token: string, width: number): number {
  const match = /^max\((\d+)px, ([\d.]+)vw\)$/.exec(token)
  if (!match) throw new Error(`unexpected token ${token}`)
  return Math.max(Number(match[1]), (Number(match[2]) / 100) * width)
}

describe('legibility', () => {
  it.each([
    [1280, 28, 56],
    [1920, 28, 56],
    [3840, 56, 112],
  ])('%ipx wide: base >= %ipx, headline >= %ipx', (width, base, headline) => {
    expect(px(KIOSK_TYPE.base, width)).toBeGreaterThanOrEqual(base)
    expect(px(KIOSK_TYPE.headline, width)).toBeGreaterThanOrEqual(headline)
  })

  it('every token pair is at least 7:1', () => {
    expect(contrast(KIOSK_COLORS.text, KIOSK_COLORS.bg)).toBeGreaterThanOrEqual(7)
    expect(contrast(KIOSK_COLORS.bandText, KIOSK_COLORS.bandBg)).toBeGreaterThanOrEqual(7)
    // The sign-in link: the band colour on the page colour.
    expect(contrast(KIOSK_COLORS.bandBg, KIOSK_COLORS.bg)).toBeGreaterThanOrEqual(7)
  })

  it('the frame draws with its tokens', () => {
    expect(rule('.frame')).toContain('font-size: var(--kiosk-font-base)')
    expect(rule('.frame')).toContain('color: var(--kiosk-text)')
    expect(rule('.band')).toContain('font-size: var(--kiosk-font-headline)')
    expect(code(CSS)).not.toMatch(/#[0-9a-f]{3,8}\b/i)
  })

  it('fills the viewport below the alert bar without scrolling or a pointer', () => {
    expect(rule('.frame')).toContain('position: fixed')
    expect(rule('.frame')).toContain('top: var(--pulse-alert-height, 0px)')
    expect(rule('.frame')).toContain('overflow: hidden')
    expect(rule('.body')).toContain('min-height: 0')
    expect(rule('.body')).toContain('overflow: hidden')
    expect(rule('.body')).toContain('pointer-events: none')
    expect(code(CSS)).toMatch(/\.frame:not\(\[data-over\]\) \* \{\s*cursor: none !important/)
    expect(code(CSS)).not.toMatch(/(^|[\s;])(width|height):\s*\d+px/)
  })
})

describe('two worlds, read-only', () => {
  const files = Object.entries(SOURCES)

  it.each(files)('%s imports no COBRA, MUI or other icon set, and no telemetry', (_path, source) => {
    for (const specifier of extractImportSpecifiers(source)) {
      expect(specifier).not.toMatch(/@mui\/|telemetry/)
      for (const pattern of FORBIDDEN_SPECIFIER_PATTERNS) expect(specifier).not.toMatch(pattern)
    }
  })

  it.each(files)('%s makes no write and names no display endpoint', (_path, source) => {
    expect(code(source)).not.toMatch(/\bapi\.(post|put|patch|delete)\b/)
    expect(code(source)).not.toMatch(/auth\/display|\/display\/|new Date\(|Date\.now\(/)
  })
})

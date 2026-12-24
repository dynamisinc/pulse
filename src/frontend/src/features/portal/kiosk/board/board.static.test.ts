/**
 * Story 19 (#783): rules read off disk (two worlds, scenario time, no interaction or
 * telemetry, motion, legibility, the chip corner), plus the pure scale and colour maths.
 */
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { contrastRatio, onColor } from '@/features/channels'
import { SHELL_Z } from '@/features/participant-shell/mountContract'
import { readSrcFile } from '@/test/readSource'
import { extractImportSpecifiers, FORBIDDEN_SPECIFIER_PATTERNS } from '@/test/twoWorlds'
import { portalTokens } from '../../skin'
import {
  BOARD_DESIGN_HEIGHT, chipReservePx, computeBoardScale, useBoardScale,
} from './boardScale'
import { headlineSize } from './headlineSize'
import { KIOSK_CONTRAST, KIOSK_PALETTE, kioskAccent, kioskVars } from './kioskTokens'

const SOURCES = import.meta.glob(['./**/*.{ts,tsx}', '!./**/*.test.{ts,tsx}', '!./testUtils.tsx'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

const code = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

const CSS = code(readSrcFile('features/portal/kiosk/board/KioskPortalBoard.module.css'))
  .replace(/\r\n/g, '\n')
const rule = (selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // A rule of its own: not the second line of a selector list.
  return CSS.match(new RegExp(`(?<![,\\w])\\n${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? ''
}
const px = (block: string, property: string) =>
  Number(block.match(new RegExp(`(?:^|[\\s;])${property}:\\s*(\\d+)px`))?.[1])

describe('two worlds, scenario time, read-only', () => {
  it('covers the folder', () => {
    expect(Object.keys(SOURCES)).toContain('./KioskPortalBoard.tsx')
  })

  it.each(Object.entries(SOURCES))('%s', (_path, source) => {
    for (const specifier of extractImportSpecifiers(source)) {
      for (const pattern of FORBIDDEN_SPECIFIER_PATTERNS) expect(specifier).not.toMatch(pattern)
      expect(specifier).not.toMatch(/^@mui\/|telemetry|services\/api/i)
      // Hooks, never the portal modules' own components.
      expect(specifier).not.toMatch(/\/(TopStories|SocialStream|Trending|PressLatest)Module$/)
    }
    expect(code(source)).not.toMatch(/\bDate\s*\.\s*now|\bnew\s+Date\b|\.toLocale[A-Za-z]*\s*\(/)
    expect(code(source)).not.toMatch(/<a[\s>]|<Link\b|<button|tabIndex|onClick|autoPlay/)
  })
})

describe('legible from the back of the room (1920x1080)', () => {
  it('has a 28 px base and no smaller type of its own', () => {
    expect(px(rule('.board'), 'font-size')).toBe(28)
    for (const [, size] of CSS.matchAll(/font-size:\s*(\d+)px/g)) {
      expect(Number(size)).toBeGreaterThanOrEqual(28)
    }
    expect(CSS).not.toMatch(/font-size:\s*[\d.]+r?em/)
  })

  it('has every headline at 56 px or more', () => {
    expect(px(rule('.board .name'), 'font-size')).toBeGreaterThanOrEqual(56)
    expect(px(rule('.board .leadHeadline'), 'font-size')).toBeGreaterThanOrEqual(56)
    expect(px(rule('.board .headline'), 'font-size')).toBeGreaterThanOrEqual(56)
    expect(CSS).toMatch(/headline'\]\)\s*\{\s*font-size:\s*56px/)
  })

  it('scopes every heading rule under .board, above a host\'s h1/h2 rule', () => {
    const heading = /\.(name|leadHeadline|headline|label)(?![\w-])/
    const selectors = [...CSS.matchAll(/([^{}]+)\{/g)]
      .flatMap(match => (match[1] ?? '').split(',').map(selector => selector.trim()))
      .filter(selector => heading.test(selector))
    expect(selectors.length).toBeGreaterThanOrEqual(7)
    for (const selector of selectors) expect(selector).toMatch(/^\.board /)
  })

  it('never clamps the weather headline (verbatim, D4-010)', () => {
    for (const block of CSS.match(/\.weather[^{]*\{[^}]*\}/g) ?? []) {
      expect(block).not.toMatch(/line-clamp|ellipsis|nowrap/)
    }
  })

  it.each([
    ['text on bg', KIOSK_PALETTE.text, KIOSK_PALETTE.bg],
    ['text on surface', KIOSK_PALETTE.text, KIOSK_PALETTE.surface],
    ['masthead on the portal accent', onColor(portalTokens.palette.accent), portalTokens.palette.accent],
    ['warning chip', '#ffffff', '#8b0000'],
    ['watch chip', '#ffffff', '#1f4a36'],
    ['advisory chip', '#ffffff', '#5c3200'],
  ])('%s is 7:1 or better', (_name, fg, bg) => {
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(KIOSK_CONTRAST)
  })

  it('keeps a brand accent only when it reaches 7:1', () => {
    expect(kioskAccent('#4a0d0d')).toBe('#4a0d0d')
    // 4.5:1 is enough for the portal page, not for the wall.
    expect(kioskAccent('#767676')).toBe(portalTokens.palette.accent)
    expect(kioskVars('#767676')['--pulse-skin-accent']).toBe(portalTokens.palette.accent)
  })
})

describe('long weather headlines (CR-002)', () => {
  it.each([[41, 56], [100, 44], [150, 36], [200, 36]])('%i characters draw at %i px', (length, size) => {
    expect(headlineSize(length)).toBe(size)
  })

  it('applies each step, and drops only the count line at the smallest', () => {
    for (const size of [44, 36]) {
      const step = `headline-size='${size}'\\][^{]*headline'\\]\\)\\s*\\{\\s*font-size: ${size}px`
      expect(CSS).toMatch(new RegExp(step))
    }
    const count = /headline-size='36'\] \[data-testid='weather-widget-alert-count'\]/.source
    const dropped = new RegExp(`${count}\\s*\\{\\s*display: none`)
    expect(CSS).toMatch(dropped)
    expect(CSS).not.toMatch(/weather-widget-headline[^{}]*\{[^}]*display: none/)
  })

  it('pins white text on the darkened chips', () => {
    const chips = CSS.match(/data-product-type='(?:watch|advisory)'\]\s*\{[^}]*\}/g) ?? []
    expect(chips).toHaveLength(2)
    for (const chip of chips) expect(chip).toContain('color: #ffffff !important')
  })
})

describe('motion (AC4) and footprint (AC3)', () => {
  it('only fades once, never cycles, and cuts under reduced motion', () => {
    expect(CSS).not.toMatch(/infinite|marquee|transition:|scroll-snap|alternate/)
    expect(CSS.match(/animation:/g)).toHaveLength(2)
    expect(CSS).toMatch(/animation:\s*boardFade 400ms ease-out;/)
    expect(CSS).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.fade\s*\{\s*animation:\s*none/)
    for (const source of Object.values(SOURCES)) {
      expect(code(source)).not.toMatch(/setInterval/)
    }
  })

  it('gives the social and trending strip a fixed height', () => {
    // The hero too, so the headline under it keeps its room.
    expect(px(rule('.hero figure > div'), 'height')).toBeGreaterThan(0)
    expect(rule('.strip')).toMatch(/flex:\s*none/)
    expect(px(rule('.strip'), 'height')).toBeGreaterThan(0)
    expect(rule('.tags')).toMatch(/grid-template-rows:\s*repeat\(4, 32px\)/)
  })

  it('is one screen with no scroll and no pointer', () => {
    expect(px(rule('.board'), 'height')).toBe(BOARD_DESIGN_HEIGHT)
    expect(rule('.board')).toMatch(/overflow:\s*hidden/)
    expect(rule('.board')).toMatch(/cursor:\s*none/)
    expect(CSS).not.toMatch(/overflow(-[xy])?:\s*(auto|scroll)/)
  })
})

describe('the EXERCISE chip is never covered (AC5)', () => {
  it('has no stacking level and nothing pinned to the screen', () => {
    expect(CSS).not.toMatch(/z-index|position:\s*(fixed|sticky)/)
    // The chip sits above the whole content region the board lives in.
    expect(SHELL_Z.chrome).toBeGreaterThan(SHELL_Z.content)
  })

  it.each([
    [1280, 720, 150], [1920, 1080, 170], [1920, 1080, 320], [3840, 2160, 260], [1024, 768, 160],
  ])('at %ix%i with %i px above it, ends above the chip corner', (width, height, top) => {
    const scale = computeBoardScale(width, height, top)
    const bottom = top + BOARD_DESIGN_HEIGHT * scale
    expect(bottom).toBeLessThanOrEqual(height - chipReservePx(width) + 0.01)
    expect(1920 * scale).toBeLessThanOrEqual(width + 0.01)
  })

  it('is the same composition at 720p, 1080p and 4K (zoom 2/3, 1, 2)', () => {
    expect(computeBoardScale(1920, 1080, 170)).toBe(1)
    expect(computeBoardScale(1280, 720, 100)).toBeCloseTo(2 / 3)
    expect(computeBoardScale(3840, 2160, 300)).toBe(2)
  })
})

describe('useBoardScale', () => {
  const { innerWidth, innerHeight } = window
  afterEach(() => {
    Object.assign(window, { innerWidth, innerHeight })
    vi.unstubAllGlobals()
  })

  it('observes the nearest boxed ancestor, past display: contents, and re-fits', () => {
    const watched = new Map<Element, () => void>()
    vi.stubGlobal('ResizeObserver', class {
      readonly callback: () => void
      constructor(callback: () => void) {
        this.callback = callback
      }

      observe(target: Element) {
        watched.set(target, this.callback)
      }
      disconnect() {}
    })
    Object.assign(window, { innerWidth: 1920, innerHeight: 1080 })
    const boxed = document.createElement('div')
    const wrapper = document.createElement('div')
    const inner = document.createElement('div')
    const node = document.createElement('main')
    wrapper.style.display = 'contents'
    inner.style.display = 'contents'
    boxed.append(wrapper)
    wrapper.append(inner)
    inner.append(node)
    document.body.append(boxed)
    let top = 170
    node.getBoundingClientRect = () => ({ top }) as DOMRect
    const ref = { current: node }
    const { result, unmount } = renderHook(() => useBoardScale(ref))
    expect(result.current).toBe(1)
    expect([...watched.keys()]).toEqual(expect.arrayContaining([boxed, node]))
    expect(watched.has(wrapper) || watched.has(inner)).toBe(false)
    top = 320
    act(() => watched.get(boxed)?.())
    expect(result.current).toBe(computeBoardScale(1920, 1080, 320))
    unmount()
    boxed.remove()
  })

  it('measures from the element\'s top and follows a resize', async () => {
    const node = document.createElement('main')
    node.getBoundingClientRect = () => ({ top: 320 }) as DOMRect
    Object.assign(window, { innerWidth: 1920, innerHeight: 1080 })
    const ref = { current: node }
    const { result } = renderHook(() => useBoardScale(ref))
    expect(result.current).toBe(computeBoardScale(1920, 1080, 320))
    expect(result.current).toBeLessThan(1)
    act(() => {
      Object.assign(window, { innerWidth: 3840, innerHeight: 2160 })
      window.dispatchEvent(new Event('resize'))
    })
    expect(result.current).toBe(computeBoardScale(3840, 2160, 320))
  })
})

/**
 * theme/focusRing.test.tsx
 * ---------------------------------------------------------------------------
 * #932 (JD-03; Section 508 (c), WCAG 2.4.7 and 1.4.11): the staff keyboard focus ring.
 *
 *  - Every ring colour is COMPUTED against every surface it serves (3:1, the non-text bar),
 *    never an eyeballed ratio.
 *  - The COBRA theme hands the ring to every MUI ButtonBase, and a real keyboard Tab draws it.
 *  - Every dark console surface sets the dark ring scope, so a new dark panel that forgets
 *    it fails here instead of shipping a 1.6:1 cobalt ring on a dark card.
 */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import Button from '@mui/material/Button'
import { ThemeProvider } from '@mui/material/styles'
import { contrastRatio } from '@/test/contrast'
import { consoleChrome } from '@/features/controller/consoleChrome'
import { staffShellTokens } from '@/features/staffShell/staffShellTokens'
import { cobraTheme } from './cobraTheme'
import {
  STAFF_FOCUS_RING_VAR,
  STAFF_FOCUS_SELECTOR,
  staffFocusScopeProps,
  darkChromeFocusScope,
  navyFocusScope,
  staffFocusOutline,
  staffFocusRingColors,
  staffFocusRingInsetSx,
  staffFocusRingSx,
} from './focusRing'

/** WCAG 1.4.11: a focus indicator is a non-text graphic, so 3:1 against what it sits on. */
const NON_TEXT = 3
const { palette } = cobraTheme

const LIGHT_SURFACES: Record<string, string> = {
  'background.paper (white panels, dialogs, menus)': palette.background.paper,
  'background.default (the #f8f8f8 staff work area)': palette.background.default,
  'breadcrumb.background': palette.breadcrumb.background,
  'grid.light (table header)': palette.grid.light,
  'grid.main (selected row, command-palette highlight)': palette.grid.main,
  'primary.light (silver-white chips)': palette.primary.light,
  'primary.main (silver secondary buttons)': palette.primary.main,
  'preview stage mat (#e9edf1)': '#e9edf1',
}

const DARK_SURFACES: Record<string, string> = {
  'consoleChrome.bg': consoleChrome.bg,
  'consoleChrome.panel': consoleChrome.panel,
  'consoleChrome.card': consoleChrome.card,
}

const NAVY_SURFACES: Record<string, string> = {
  'staff header navy': staffShellTokens.header.background,
  'staff header border': staffShellTokens.header.borderColor,
}

describe('focus ring colours clear 3:1 on every surface they serve', () => {
  it.each(Object.entries(LIGHT_SURFACES))('light ring (cobalt) on %s', (_name, ground) => {
    expect(contrastRatio(staffFocusRingColors.light, ground)).toBeGreaterThanOrEqual(NON_TEXT)
  })

  it.each(Object.entries(DARK_SURFACES))('dark ring (console blue) on %s', (_name, ground) => {
    expect(contrastRatio(staffFocusRingColors.darkChrome, ground)).toBeGreaterThanOrEqual(NON_TEXT)
  })

  it.each(Object.entries(NAVY_SURFACES))('navy ring (white) on %s', (_name, ground) => {
    expect(contrastRatio(staffFocusRingColors.navy, ground)).toBeGreaterThanOrEqual(NON_TEXT)
  })

  it('the dark ring IS the console accent, not a second blue', () => {
    expect(staffFocusRingColors.darkChrome).toBe(consoleChrome.blue)
  })

  it('cobalt would fail on the dark chrome and the navy header (why the scopes exist)', () => {
    for (const ground of [...Object.values(DARK_SURFACES), staffShellTokens.header.background]) {
      expect(contrastRatio(staffFocusRingColors.light, ground)).toBeLessThan(NON_TEXT)
    }
  })
})

describe('focus ring tokens', () => {
  it('the outline reads the scope property and falls back to cobalt', () => {
    expect(staffFocusOutline)
      .toBe(`2px solid var(${STAFF_FOCUS_RING_VAR}, ${staffFocusRingColors.light})`)
    expect(staffFocusRingSx).toEqual({ outline: staffFocusOutline, outlineOffset: '2px' })
    expect(staffFocusRingInsetSx).toEqual({ outline: staffFocusOutline, outlineOffset: '-2px' })
  })

  it('the scopes set the property to the matching colour', () => {
    const { darkChrome, navy } = staffFocusRingColors
    expect(darkChromeFocusScope).toEqual({ [STAFF_FOCUS_RING_VAR]: darkChrome })
    expect(navyFocusScope).toEqual({ [STAFF_FOCUS_RING_VAR]: navy })
  })
})

describe('the COBRA theme gives every MUI ButtonBase the ring', () => {
  const overrides = cobraTheme.components

  it('ButtonBase draws the ring on its keyboard-only focus state', () => {
    expect(overrides?.MuiButtonBase?.styleOverrides?.root).toEqual({
      '&.Mui-focusVisible': staffFocusRingSx,
    })
  })

  it.each(['MuiMenuItem', 'MuiListItemButton', 'MuiTab'] as const)(
    // Config only: jsdom does not drive MUI's keyboard-focus state for these rows. The real
    // menus were checked in the browser in the #932 keyboard pass (inset cobalt ring).
    '%s draws it inside its box (a clipped, edge-to-edge row)',
    name => {
      expect(overrides?.[name]?.styleOverrides?.root).toEqual({
        '&.Mui-focusVisible': staffFocusRingInsetSx,
      })
    },
  )

  it('a keyboard Tab onto a COBRA button draws the ring', async () => {
    const user = userEvent.setup()
    render(
      <ThemeProvider theme={cobraTheme}>
        <Button>Approve</Button>
      </ThemeProvider>,
    )
    await user.tab()

    const button = screen.getByRole('button', { name: 'Approve' })
    expect(button).toHaveFocus()
    expect(button).toHaveClass('Mui-focusVisible')
    expect(button).toHaveStyle({ outlineOffset: '2px' })
  })
})

describe('the staff shell selector (plain controls)', () => {
  // `:focus-visible` is the state, not the scope: strip it to test which elements qualify.
  const scope = STAFF_FOCUS_SELECTOR.replace(/:focus-visible$/, '')

  function mount(html: string): void {
    document.body.innerHTML = html
  }

  it('ends in :focus-visible, so a mouse click draws nothing', () => {
    expect(STAFF_FOCUS_SELECTOR.endsWith(':focus-visible')).toBe(true)
  })

  it('reaches plain controls under a staff scope (the frame, a marked portal)', () => {
    const attr = Object.keys(staffFocusScopeProps)[0]
    mount(`<div ${attr}>
      <button id="b">b</button><a id="a" href="#x">a</a><div id="r" role="button">r</div>
      <details><summary id="s">s</summary></details>
      <input id="c" type="checkbox"><input id="o" type="radio">
      <input id="t" type="text"><div id="d" tabindex="0">d</div>
    </div>`)
    for (const id of ['b', 'a', 'r', 's', 'c', 'o']) {
      expect(document.getElementById(id)?.matches(scope), id).toBe(true)
    }
    for (const id of ['t', 'd']) {
      expect(document.getElementById(id)?.matches(scope), id).toBe(false)
    }
  })

  it('reaches nothing outside a staff scope', () => {
    mount('<button id="b">b</button>')
    expect(document.getElementById('b')?.matches(scope)).toBe(false)
  })

  it('never reaches the participant world inside a staff scope', () => {
    const attr = Object.keys(staffFocusScopeProps)[0]
    mount(`<div ${attr}>
      <div data-skin-scope="outlet-1"><div><button id="skin">s</button></div></div>
      <section data-participant-preview><div><button id="preview">p</button></div></section>
      <button id="staff">ok</button>
    </div>`)
    expect(document.getElementById('skin')?.matches(scope)).toBe(false)
    expect(document.getElementById('preview')?.matches(scope)).toBe(false)
    expect(document.getElementById('staff')?.matches(scope)).toBe(true)
  })
})

describe('every dark console surface sets the dark ring scope', () => {
  const files: Record<string, string> = import.meta.glob('../features/**/*.tsx', {
    eager: true, query: '?raw', import: 'default',
  })
  /** A dark chrome ground set on its own `sx` line (the surface pattern; inline chips are not). */
  const DARK_GROUND = /^\s*bgcolor: (?:chrome|consoleChrome)\.(?:bg|panel|card),\s*$/

  it('scans real files (never passes on an empty glob)', () => {
    const darkFiles = Object.entries(files).filter(([, src]) => src.split('\n').some(l => DARK_GROUND.test(l)))
    expect(darkFiles.length).toBeGreaterThan(10)
  })

  /**
   * The line after a dark ground spreads the scope, or opens a `// Focus ring:` comment that
   * says why not: a ring drawn OUTSIDE a dark control sits on the ground around it, so a dark
   * pill on the light console keeps cobalt.
   */
  function scopedOrExplained(next: string | undefined): boolean {
    const line = next?.trim() ?? ''
    return line === '...darkChromeFocusScope,' || line.startsWith('// Focus ring:')
  }

  it('each dark ground is followed by ...darkChromeFocusScope (or says why not)', () => {
    const missing: string[] = []
    for (const [path, src] of Object.entries(files)) {
      if (path.includes('.test.')) continue
      const lines = src.split('\n')
      lines.forEach((line, i) => {
        if (DARK_GROUND.test(line) && !scopedOrExplained(lines[i + 1])) {
          missing.push(`${path}:${i + 1}`)
        }
      })
    }
    expect(missing).toEqual([])
  })
})

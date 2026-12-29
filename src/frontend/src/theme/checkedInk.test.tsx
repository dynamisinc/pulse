import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import Checkbox from '@mui/material/Checkbox'
import { ThemeProvider } from '@mui/material/styles'
import { contrastRatio } from '@/test/contrast'
import { cobraTheme } from './cobraTheme'

/** A ticked box must not look disabled: 3:1 (WCAG 1.4.11) on the staff work area, not grey. */
it('draws a ticked checkbox in the action colour, and leaves a disabled one alone', () => {
  render(
    <ThemeProvider theme={cobraTheme}>
      <Checkbox checked readOnly slotProps={{ input: { 'aria-label': 'on' } }} />
      <Checkbox checked disabled slotProps={{ input: { 'aria-label': 'off' } }} />
    </ThemeProvider>,
  )
  const ink = (name: string) =>
    getComputedStyle(screen.getByLabelText(name).parentElement as HTMLElement).color
  expect(ink('on')).toBe('rgb(0, 32, 194)')
  expect(ink('off')).not.toBe('rgb(0, 32, 194)')
  expect(contrastRatio('#0020c2', cobraTheme.palette.background.default)).toBeGreaterThan(3)
})

/**
 * features/social/messages/DmDisclosure.test.tsx
 * Story 06: the line is visible text, says only that staff can see messages, cannot be
 * dismissed, and stays in the participant world.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { readSrcFile } from '@/test/readSource'
import { DM_DISCLOSURE_TEXT, DmDisclosure } from './DmDisclosure'

describe('DmDisclosure', () => {
  it('shows the standing line as visible text in a note', () => {
    render(<DmDisclosure />)
    expect(screen.getByRole('note')).toHaveTextContent('Exercise staff can see direct messages.')
    expect(screen.getByText(DM_DISCLOSURE_TEXT)).toBeVisible()
  })

  it('is not dismissible: no control of any kind, and no tooltip-only text', () => {
    const { container } = render(<DmDisclosure />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(container.querySelector('[title]')).toBeNull()
  })

  it('gives no sign of who is watching, or whether anyone is now (XC-002)', () => {
    expect(DM_DISCLOSURE_TEXT).not.toMatch(
      /controller|evaluator|planner|watching|monitoring|right now|live|currently/i,
    )
  })

  it('draws ink on the panel at WCAG AA contrast', () => {
    const css = readSrcFile('features/social/messages/DmDisclosure.module.css')
    expect(css).toContain('color: var(--pc-ink);')
    expect(css).toContain('background: var(--pc-panel);')
    const tokens = readSrcFile('features/social/theme/social.module.css')
    const luminance = (name: string) => {
      const hex = tokens.match(new RegExp(`${name}: #([0-9a-f]{6})`))?.[1] ?? ''
      const [r = 0, g = 0, b = 0] = [0, 2, 4].map(at => {
        const c = parseInt(hex.slice(at, at + 2), 16) / 255
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const ratio = (luminance('--pc-panel') + 0.05) / (luminance('--pc-ink') + 0.05)
    expect(ratio).toBeGreaterThanOrEqual(4.5)
  })

  it('stays in the participant world (no MUI, no COBRA theme)', () => {
    const source = readSrcFile('features/social/messages/DmDisclosure.tsx')
    expect(source).not.toMatch(/from '(@mui|@emotion|@\/theme)/)
    expect(readSrcFile('features/social/messages/DmDisclosure.module.css'))
      .not.toMatch(/cobra-|--mui/i)
  })
})

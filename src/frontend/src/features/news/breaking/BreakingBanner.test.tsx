import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SkinScope } from '@/features/channels'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { BreakingBanner } from './BreakingBanner'
import { STYLE_SKINS, courierLedger, newsline7 } from './breakingTestUtils'

const TEXT = 'Bridge closed <b>both ways</b> & "reopening" tonight'

function renderBanner(skin: (typeof STYLE_SKINS)[number][1], text = TEXT) {
  return render(
    <SkinScope scopeId="outlet-banner-test" tokens={skin}>
      <BreakingBanner text={text} skin={skin} />
    </SkinScope>,
  )
}

describe.each(STYLE_SKINS)('BreakingBanner (%s)', (style, skin) => {
  it('draws the skin label, the skin style and the controller text', () => {
    const { container } = renderBanner(skin)
    const banner = container.querySelector('[data-breaking-banner]')
    expect(banner).toHaveAttribute('data-breaking-style', style)
    expect(banner).toHaveTextContent(skin.breaking.vocabulary)
    expect(banner).toHaveTextContent(TEXT)
  })

  it('renders the text as TEXT: markup characters are inert', () => {
    const { container } = renderBanner(skin)
    expect(container.querySelector('b')).toBeNull()
    expect(container.querySelector('p')?.textContent).toBe(TEXT)
  })

  it('has zero platform-authored strings: only the vocabulary and the text', () => {
    const { container } = renderBanner(skin)
    const leftover = (container.textContent ?? '')
      .replace(skin.breaking.vocabulary, '')
      .replace(TEXT, '')
      .trim()
    expect(leftover).toBe('')
    expect(container.textContent ?? '').not.toMatch(/exercise|simulat|drill/i)
  })

  it('is not color-only: the label text is present, with no animation and no live role', () => {
    const { container } = renderBanner(skin)
    expect(container.querySelector('span')?.textContent).toBe(skin.breaking.vocabulary)
    expect(container.querySelector('[role], [aria-live]')).toBeNull()
    expect(container.querySelector('[style*="animation"]')).toBeNull()
  })

  it('has no serious axe violations', async () => {
    const { container } = renderBanner(skin)
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})

describe('BreakingBanner label', () => {
  it('draws no label element when the skin vocabulary is empty', () => {
    const skin = { ...newsline7, breaking: { style: 'bar' as const, vocabulary: '' } }
    const { container } = renderBanner(skin, 'Just the text')
    expect(container.querySelector('span')).toBeNull()
    expect(container).toHaveTextContent('Just the text')
  })

  it('does not rewrite or uppercase the text (case is the skin label only)', () => {
    const { container } = renderBanner(courierLedger, 'Mixed Case text')
    expect(container.querySelector('p')?.textContent).toBe('Mixed Case text')
  })
})

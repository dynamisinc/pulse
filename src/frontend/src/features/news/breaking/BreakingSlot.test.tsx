import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SkinScope } from '@/features/channels'
import { contrastRatio } from '@/features/channels/skin/contrast'
import { BREAKING_ANNOUNCE_DELAY_MS } from './BreakingSlot'
import slotStyles from './BreakingSlot.module.css'
import { BreakingBanner } from './BreakingBanner'
import { REAL_SKINS, STYLE_SKINS, itemWith, newsline7, renderSlot } from './breakingTestUtils'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

/** Every distinct non-empty text the polite region ever held (the announcements spoken). */
function watchAnnouncements(container: HTMLElement) {
  const spoken: string[] = []
  const note = () => {
    const region = container.querySelector('[data-testid="breaking-announcer"]')
    const text = region?.textContent ?? ''
    if (text !== '' && spoken[spoken.length - 1] !== text) spoken.push(text)
  }
  const observer = new MutationObserver(note)
  observer.observe(container, { childList: true, subtree: true, characterData: true })
  return {
    spoken,
    note,
    stop: () => observer.disconnect(),
  }
}

function settle(ms = BREAKING_ANNOUNCE_DELAY_MS + 50) {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

describe.each(REAL_SKINS)('empty by default (%s)', (_name, tokens) => {
  it.each([
    ['breaking null', itemWith(null)],
    ['no breaking key', itemWith(undefined)],
    ['a bare true', itemWith(true)],
    ['blank text', itemWith({ text: '  ' })],
  ])('renders no element at all: %s', (_case, item) => {
    const { container } = renderSlot(item, tokens)
    // The skin scope's own wrapper may exist; the slot adds nothing inside it.
    expect(container.querySelector('[data-breaking-slot]')).toBeNull()
    expect(container.querySelector('[data-breaking-banner]')).toBeNull()
    expect(container.querySelector('[role], [aria-live]')).toBeNull()
    expect(container.textContent).toBe('')
    settle()
    expect(container.textContent).toBe('')
  })
})

describe.each(STYLE_SKINS)('filled (%s)', (style, tokens) => {
  it('shows the skin label and the controller text, announces nothing on first load', () => {
    const { container } = renderSlot(itemWith({ text: 'Dam failure imminent' }), tokens)
    const banner = container.querySelector('[data-breaking-banner]')
    expect(banner).toHaveAttribute('data-breaking-style', style)
    expect(banner).toHaveTextContent(tokens.breaking.vocabulary)
    expect(banner).toHaveTextContent('Dam failure imminent')
    settle()
    expect(container.querySelector('[data-testid="breaking-announcer"]')?.textContent).toBe('')
  })

  it('the wrapper carries the skin style and the class the CSS keys on', () => {
    const { container } = renderSlot(itemWith({ text: 'x' }), tokens)
    const wrapper = container.querySelector('[data-breaking-slot]')
    expect(wrapper).toHaveAttribute('data-breaking-style', style)
    expect(slotStyles.slot).toBeTruthy()
    expect(wrapper).toHaveClass(slotStyles.slot as string)
    expect(wrapper?.firstElementChild).toHaveClass(slotStyles.well as string)
  })

  it('has AA contrast (4.5:1) for the pair this style actually draws', () => {
    const { container } = renderSlot(itemWith({ text: 'x' }), tokens)
    const scope = container.querySelector<HTMLElement>('[style*="--pulse-skin-breaking"]')
    const read = (name: string) => scope?.style.getPropertyValue(name) ?? ''
    // rule draws the skin text colour on the page background; the others the on-colour text
    // over the breaking fill.
    const [fg, bg] = style === 'rule'
      ? ['--pulse-skin-text', '--pulse-skin-bg']
      : ['--pulse-skin-on-breaking', '--pulse-skin-breaking']
    expect(read(bg)).not.toBe('')
    expect(read(fg)).not.toBe('')
    expect(contrastRatio(read(fg), read(bg))).toBeGreaterThanOrEqual(4.5)
  })
})

describe('live change (polite, once)', () => {
  it('set: banner appears at once, region is empty first, then speaks once', () => {
    const view = renderSlot(itemWith(null), newsline7)
    const watch = watchAnnouncements(view.container)
    expect(view.container.querySelector('[data-breaking-banner]')).toBeNull()

    view.update(itemWith({ text: 'Dam failure imminent' }))
    // Intermediate render 1: banner is there, the (new) region exists and is still silent.
    expect(view.container.querySelector('[data-breaking-banner]')).not.toBeNull()
    const region = view.container.querySelector('[data-testid="breaking-announcer"]')
    expect(region).toHaveAttribute('aria-live', 'polite')
    expect(region).toHaveAttribute('role', 'status')
    expect(region?.textContent).toBe('')

    settle()
    // Intermediate render 2: exactly one announcement: label then text.
    expect(region?.textContent).toBe('BREAKING NEWS Dam failure imminent')
    settle(5000)
    watch.note()
    expect(watch.spoken).toEqual(['BREAKING NEWS Dam failure imminent'])
    expect(view.container.querySelector('[aria-live="assertive"]')).toBeNull()
    watch.stop()
  })

  it('change: speaks the new text once; a quick A then B speaks only B', () => {
    const view = renderSlot(itemWith({ text: 'First' }), newsline7)
    const watch = watchAnnouncements(view.container)
    settle()
    expect(watch.spoken).toEqual([])

    view.update(itemWith({ text: 'Second' }))
    act(() => vi.advanceTimersByTime(BREAKING_ANNOUNCE_DELAY_MS / 2))
    view.update(itemWith({ text: 'Third' }))
    expect(view.container.querySelector('[data-breaking-banner] p')?.textContent).toBe('Third')
    watch.note()
    expect(watch.spoken).toEqual([])
    settle()
    settle(5000)
    watch.note()
    expect(watch.spoken).toEqual(['BREAKING NEWS Third'])
    watch.stop()
  })

  it('clear: the banner and the region disappear without a reload, nothing is spoken', () => {
    const view = renderSlot(itemWith({ text: 'First' }), newsline7)
    const watch = watchAnnouncements(view.container)
    view.update(itemWith(null))
    expect(view.container.querySelector('[data-breaking-slot]')).toBeNull()
    expect(view.container.textContent).toBe('')
    settle()
    watch.note()
    expect(watch.spoken).toEqual([])
    // A later set speaks again (the cleared state is a fresh baseline).
    view.update(itemWith({ text: 'Again' }))
    settle()
    watch.note()
    expect(watch.spoken).toEqual(['BREAKING NEWS Again'])
    watch.stop()
  })

  it('does not speak an unchanged text again on an unrelated re-render', () => {
    const view = renderSlot(itemWith(null), newsline7)
    const watch = watchAnnouncements(view.container)
    view.update(itemWith({ text: 'Same' }))
    settle()
    view.update({ ...itemWith({ text: 'Same' }), headline: 'Rewritten headline' })
    settle(5000)
    watch.note()
    expect(watch.spoken).toEqual(['BREAKING NEWS Same'])
    watch.stop()
  })

  it('unmounting before the delay never speaks (no timer leak)', () => {
    const view = renderSlot(itemWith(null), newsline7)
    view.update(itemWith({ text: 'Gone' }))
    view.unmount()
    expect(() => settle()).not.toThrow()
  })
})

describe('inert text', () => {
  it('markup characters in the controller text and in the announcement stay text', () => {
    const view = renderSlot(itemWith(null), newsline7)
    const text = '<img src=x onerror="alert(1)"> & <script>bad()</script>'
    view.update(itemWith({ text }))
    settle()
    expect(view.container.querySelector('img, script, b')).toBeNull()
    expect(view.container.querySelector('[data-breaking-banner] p')?.textContent).toBe(text)
    expect(view.container.querySelector('[data-testid="breaking-announcer"]')?.textContent)
      .toBe(`BREAKING NEWS ${text}`)
  })
})

describe('zero platform chrome', () => {
  it('nothing in the slot carries aria-label, title, alt or aria-describedby', () => {
    const view = renderSlot(itemWith({ text: 'Dam failure imminent' }), newsline7)
    settle()
    const slot = view.container.querySelector('[data-breaking-slot]')
    expect(slot).not.toBeNull()
    expect(slot?.querySelector('[aria-label], [aria-labelledby], [aria-describedby], [title], [alt]'))
      .toBeNull()
    expect(slot?.querySelector('img, svg, input, button, a')).toBeNull()
  })

  it('the only strings present are the skin vocabulary and the controller text', () => {
    const view = renderSlot(itemWith(null), newsline7)
    view.update(itemWith({ text: 'Dam failure imminent' }))
    settle()
    const leftover = (view.container.textContent ?? '')
      .split('BREAKING NEWS').join('')
      .split('Dam failure imminent').join('')
      .trim()
    expect(leftover).toBe('')
  })

  it('the shared banner outside the slot renders the same markup (home reuse)', () => {
    const slot = renderSlot(itemWith({ text: 'Same' }), newsline7)
    const banner = render(
      <SkinScope scopeId="outlet-home-test" tokens={newsline7}>
        <BreakingBanner text="Same" skin={newsline7} />
      </SkinScope>,
    )
    expect(banner.container.querySelector('[data-breaking-banner]')?.outerHTML)
      .toBe(slot.container.querySelector('[data-breaking-banner]')?.outerHTML)
  })
})

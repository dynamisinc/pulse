/**
 * Story 18 (#782): the alert bar's type on the display. jsdom does no layout, so the bar's height
 * is supplied by the test; the real sizes are checked in a browser.
 */
import { useRef } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ALERT_BAR_STEPS_VW,
  ALERT_BAR_TYPE_VAR,
  alertBarType,
  nextAlertBarStep,
} from './alertBarFit'
import { SHELL_KIOSK_STYLES } from './shellKioskStyles'
import { useAlertBarFit } from './useAlertBarFit'

describe('the sizing rule', () => {
  const px = (width: number) => (ALERT_BAR_STEPS_VW[0] / 100) * width

  it.each([[1280, 18.7], [1920, 28], [3840, 56]])('%ipx wide: %ipx type', (width, expected) => {
    expect(px(width)).toBeCloseTo(expected, 1)
  })

  it('scales with the viewport, with no floor, and reads the fitted size', () => {
    expect(SHELL_KIOSK_STYLES)
      .toContain(`font-size: var(${ALERT_BAR_TYPE_VAR}, 1.4584vw) !important`)
    expect(SHELL_KIOSK_STYLES).not.toContain('max(')
  })

  it('steps down in order to 0.9vw', () => {
    expect([...ALERT_BAR_STEPS_VW]).toEqual([1.4584, 1.25, 1.05, 0.9])
  })

  it.each([
    [720, 396, 0, 0], // exactly 55%: fits
    [720, 397, 0, 1],
    [720, 900, 2, 3],
    [720, 900, 3, 3], // the last step: the board shrinks instead
    [1080, 480, 0, 0],
    [1080, 600, 0, 1],
  ])('viewport %i, bar %i, step %i -> %i', (viewport, bar, step, next) => {
    expect(nextAlertBarStep(viewport, bar, step)).toBe(next)
  })
})

describe('useAlertBarFit', () => {
  afterEach(() => vi.restoreAllMocks())

  function Frame() {
    const ref = useRef<HTMLDivElement>(null)
    useAlertBarFit(ref)
    return <div ref={ref} />
  }
  const Shell = ({ framed = true }: { readonly framed?: boolean }) => (
    <div data-testid="pulse-shell-root">
      <div data-testid="pulse-alert-bar" />
      {framed && <Frame />}
    </div>
  )

  it('picks the largest size that fits, re-fits on new content, and cleans up', async () => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(720)
    let perVw = 250
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const size = parseFloat((this as HTMLElement).style.getPropertyValue(ALERT_BAR_TYPE_VAR))
      return { height: size * perVw } as DOMRect
    })
    const view = render(<Shell />)
    const bar = screen.getByTestId('pulse-alert-bar')
    const type = () => bar.style.getPropertyValue(ALERT_BAR_TYPE_VAR)
    expect(type()).toBe(alertBarType(0)) // 1.4584 * 250 = 365 <= 396

    perVw = 360 // 525, 450, 378
    act(() => { bar.append('another alert') })
    await waitFor(() => expect(type()).toBe('1.05vw'))

    perVw = 1000
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(type()).toBe('0.9vw')

    perVw = 100 // alerts cleared: back to full size
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(type()).toBe(alertBarType(0))

    view.rerender(<Shell framed={false} />)
    expect(type()).toBe('')
  })
})

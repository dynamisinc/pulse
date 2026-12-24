/**
 * features/portal/kiosk/frame/useAlertBarFit.ts
 * ---------------------------------------------------------------------------
 * Fits the shell's alert bar to the display (rules in `alertBarFit.ts`). It tries the largest size
 * and steps down synchronously, measuring the bar each time, so the largest size that fits is
 * what paints; alerts clearing or a bigger screen step back up the same way. Re-fitted when the
 * bar's content or size changes and when the window does. The bar publishes its own height, so the
 * frame and the board follow.
 *
 * World: participant (display). DOM only.
 */
import { useLayoutEffect, type RefObject } from 'react'
import { ALERT_BAR_TYPE_VAR, alertBarType, nextAlertBarStep } from './alertBarFit'
import { KIOSK_ALERT_BAR_SELECTOR } from './useNonInteractive'

export function useAlertBarFit(frameRef: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const root = frameRef.current?.closest('[data-testid="pulse-shell-root"]')
    const bar = root?.querySelector<HTMLElement>(KIOSK_ALERT_BAR_SELECTOR)
    if (!bar) return undefined

    const fit = () => {
      let step = 0
      for (;;) {
        bar.style.setProperty(ALERT_BAR_TYPE_VAR, alertBarType(step))
        const next = nextAlertBarStep(window.innerHeight, bar.getBoundingClientRect().height, step)
        if (next === step) return
        step = next
      }
    }
    fit()
    window.addEventListener('resize', fit)
    const content = new MutationObserver(fit)
    content.observe(bar, { subtree: true, childList: true, characterData: true })
    const size = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(fit)
    size?.observe(bar)
    return () => {
      window.removeEventListener('resize', fit)
      content.disconnect()
      size?.disconnect()
      bar.style.removeProperty(ALERT_BAR_TYPE_VAR)
    }
  }, [frameRef])
}

/**
 * features/portal/kiosk/frame/useNonInteractive.ts
 * ---------------------------------------------------------------------------
 * "No focusable control" on the display (story 18, #782), for whatever is mounted in the frame
 * AND the shell's alert bar (its Details and "+N more" controls, which the shell leaves to the
 * frame). Controls are neutralised in place, so their TEXT stays readable (`inert` would hide
 * headlines that are links): links lose `href`, form controls and buttons are disabled, anything
 * in the tab order leaves it. A MutationObserver covers content that arrives or re-renders.
 * The shell's overlays (pause, EndEx, break-fiction) are not touched.
 *
 * World: participant (display). DOM only.
 */
import { useLayoutEffect, type RefObject } from 'react'

export const KIOSK_ALERT_BAR_SELECTOR = '[data-testid="pulse-alert-bar"]'
const SHELL_ROOT_SELECTOR = '[data-testid="pulse-shell-root"]'
const CANDIDATES =
  'a[href], area[href], button, input, select, textarea, video[controls], audio[controls], ' +
  'iframe, summary, [tabindex], [contenteditable="true"]'

/** Marks the one thing that stays usable: the signed-out notice's link. */
export const KIOSK_KEEP_ATTRIBUTE = 'data-kiosk-keep'

/**
 * What to put back on the way out: ONE value per (element, attribute), always the latest one
 * React wrote (the ticker rewrites the Details `href` every few seconds). Elements that leave
 * the document are forgotten.
 */
export function createAttributeLog() {
  const saved = new Map<Element, Map<string, string | null>>()
  const write = (element: Element, name: string, value: string | null) => {
    if (value === null) element.removeAttribute(name)
    else element.setAttribute(name, value)
  }
  return {
    /** Sets (or, with `null`, removes) an attribute, remembering what it replaced. */
    change(element: Element, name: string, value: string | null): void {
      const before = element.getAttribute(name)
      if (before === value) return
      const values = saved.get(element) ?? new Map<string, string | null>()
      saved.set(element, values.set(name, before))
      write(element, name, value)
    },
    prune(): void {
      saved.forEach((_, element) => {
        if (!element.isConnected) saved.delete(element)
      })
    },
    restore(): void {
      saved.forEach((values, element) => {
        if (element.isConnected) values.forEach((value, name) => write(element, name, value))
      })
      saved.clear()
    },
    size(): number {
      let total = 0
      saved.forEach(values => { total += values.size })
      return total
    },
  }
}

type AttributeLog = ReturnType<typeof createAttributeLog>

function neutralise(element: Element, log: AttributeLog): void {
  if (element.matches('a[href], area[href]')) log.change(element, 'href', null)
  if (element.matches('button, input, select, textarea')) {
    if (!element.hasAttribute('disabled')) log.change(element, 'disabled', '')
  }
  if (element.matches('video, audio')) log.change(element, 'controls', null)
  if (element.hasAttribute('contenteditable')) log.change(element, 'contenteditable', null)
  const tabIndex = element.getAttribute('tabindex')
  if ((tabIndex !== null && Number(tabIndex) >= 0) || element.matches('summary, iframe')) {
    log.change(element, 'tabindex', '-1')
  }
}

export function useNonInteractive(frameRef: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const frame = frameRef.current
    if (frame === null) return undefined
    const root = frame.closest(SHELL_ROOT_SELECTOR) ?? frame
    // The alert bar outlives the frame, so it gets its controls back on the way out.
    const log = createAttributeLog()

    const sweep = () => {
      log.prune()
      root.querySelectorAll(CANDIDATES).forEach(element => {
        if (element.hasAttribute(KIOSK_KEEP_ATTRIBUTE)) return
        if (frame.contains(element) || element.closest(KIOSK_ALERT_BAR_SELECTOR)) {
          neutralise(element, log)
        }
      })
    }
    sweep()
    const observer = new MutationObserver(sweep)
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['href', 'disabled', 'tabindex', 'controls', 'contenteditable'],
    })
    return () => {
      observer.disconnect()
      log.restore()
    }
  }, [frameRef])
}

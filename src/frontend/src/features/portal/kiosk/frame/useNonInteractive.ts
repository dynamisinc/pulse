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

/** Sets (or, with `null`, removes) an attribute, recording how to put it back. */
function change(
  element: Element,
  name: string,
  value: string | null,
  undo: Array<() => void>,
): void {
  const before = element.getAttribute(name)
  if (before === value) return
  const set = (next: string | null) => {
    if (next === null) element.removeAttribute(name)
    else element.setAttribute(name, next)
  }
  set(value)
  undo.push(() => set(before))
}

function neutralise(element: Element, undo: Array<() => void>): void {
  if (element.matches('a[href], area[href]')) change(element, 'href', null, undo)
  if (element.matches('button, input, select, textarea')) {
    if (!element.hasAttribute('disabled')) change(element, 'disabled', '', undo)
  }
  if (element.matches('video, audio')) change(element, 'controls', null, undo)
  if (element.hasAttribute('contenteditable')) change(element, 'contenteditable', null, undo)
  const tabIndex = element.getAttribute('tabindex')
  if ((tabIndex !== null && Number(tabIndex) >= 0) || element.matches('summary, iframe')) {
    change(element, 'tabindex', '-1', undo)
  }
}

export function useNonInteractive(frameRef: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const frame = frameRef.current
    if (frame === null) return undefined
    const root = frame.closest(SHELL_ROOT_SELECTOR) ?? frame
    // The alert bar outlives the frame, so it gets its controls back on the way out.
    const undo: Array<() => void> = []

    const sweep = () => {
      root.querySelectorAll(CANDIDATES).forEach(element => {
        if (element.hasAttribute(KIOSK_KEEP_ATTRIBUTE)) return
        if (frame.contains(element) || element.closest(KIOSK_ALERT_BAR_SELECTOR)) {
          neutralise(element, undo)
        }
      })
    }
    sweep()
    const observer = new MutationObserver(sweep)
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['href', 'disabled', 'tabindex', 'controls'],
    })
    return () => {
      observer.disconnect()
      undo.reverse().forEach(restore => restore())
    }
  }, [frameRef])
}

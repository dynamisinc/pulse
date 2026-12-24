/**
 * features/press/testing/conformance/a11y.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY (story 15). The keyboard, "not colour alone", polite-region and
 * two-worlds DOM helpers of the accessibility sweep.
 * The axe run itself is the project's `seriousAxeViolations` (channels primitives test utils).
 * LIFT TARGET: channels-foundation 20. Never import from app code.
 */

import type { UserEvent } from '@testing-library/user-event'

/** A state chip: a decorative icon (`aria-hidden` svg) AND words. */
export function iconAndText(element: Element): { icon: boolean, text: boolean } {
  return {
    icon: element.querySelector('svg[aria-hidden="true"]') !== null,
    text: (element.textContent ?? '').trim().length > 0,
  }
}

/** The test ids (or tag names) of every polite region under `root`, sorted. */
export function politeRegions(root: Element): string[] {
  return Array.from(root.querySelectorAll('[aria-live="polite"], [role="status"], output'))
    .filter(node => node.getAttribute('aria-live') !== 'off')
    .map(node => node.getAttribute('data-testid') ?? node.tagName.toLowerCase())
    .sort()
}

/**
 * Anything on a participant page that is not the channel's own: an MUI (or COBRA-on-MUI)
 * element, or an icon that is not FontAwesome's.
 */
export function foreignUi(root: Element): string[] {
  return Array.from(root.querySelectorAll('[class*="Mui"], [class*="Cobra"], svg:not(.svg-inline--fa)'))
    .map(node => `${node.tagName.toLowerCase()} ${node.getAttribute('class') ?? ''}`)
}

/** Presses Tab until `target()` has focus. Throws when it is not reachable by keyboard. */
export async function tabTo(user: UserEvent, target: () => Element, limit = 60): Promise<void> {
  for (let presses = 0; presses < limit; presses += 1) {
    await user.tab()
    if (document.activeElement === target()) return
  }
  const wanted = target()
  throw new Error(
    `Not reachable by Tab: ${wanted.tagName} "${
      wanted.getAttribute('aria-label') ?? wanted.textContent?.trim() ?? ''
    }"`,
  )
}

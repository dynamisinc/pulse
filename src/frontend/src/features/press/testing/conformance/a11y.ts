/**
 * features/press/testing/conformance/a11y.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY (story 15). The keyboard and "not colour alone" helpers of the accessibility sweep.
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

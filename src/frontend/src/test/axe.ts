/**
 * test/axe.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY. The one axe-core check every accessibility test uses (NFR-001, #680). A screen or
 * component passes when it has no serious and no critical violation.
 *
 * jsdom does no layout or painting, so this cannot see color contrast, reflow at high zoom or a
 * focus ring. `e2e/accessibility.spec.ts` checks contrast and reflow in a real browser. Neither
 * replaces a manual test with a screen reader.
 */

import axe from 'axe-core'

/** Runs axe over `container`; returns the serious / critical violations as readable strings. */
export async function seriousAxeViolations(container: Element): Promise<string[]> {
  const results = await axe.run(container, {
    rules: { 'color-contrast': { enabled: false } },
  })
  return results.violations
    .filter(violation => violation.impact === 'serious' || violation.impact === 'critical')
    .map(violation => `${violation.id}: ${violation.help}`)
}

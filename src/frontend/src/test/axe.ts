/**
 * test/axe.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY. The one axe-core check every accessibility test uses (NFR-001, #680). A screen or
 * component passes when it has no serious and no critical violation, and when axe could run every
 * rule it tried.
 *
 * jsdom does no layout or painting, so this cannot see color contrast, reflow at high zoom or a
 * focus ring. `e2e/accessibility.spec.ts` checks contrast and reflow in a real browser. Neither
 * replaces a manual test with a screen reader.
 */

import axe from 'axe-core'
import type { AcceptedAxeFinding } from './a11y/acceptedAxeFindings'

export type { AcceptedAxeFinding } from './a11y/acceptedAxeFindings'

/**
 * A 2D canvas context that draws every string the same way, so no text looks like an icon font.
 *
 * jsdom has no 2D canvas: `getContext('2d')` returns null. `label-content-name-mismatch` (WCAG
 * 2.5.3 Label in Name) measures glyphs on a canvas to skip icon-font ligatures. With no canvas the
 * rule throws, axe files it under "incomplete" and the gate never ran it. That let the press
 * toolbar's "H4" button be named "Minor heading" (F5). With this stand-in the rule runs and treats
 * all text as words. That fits here: Pulse icons are FontAwesome SVGs, not ligature fonts.
 */
function plainTextContext(canvas: HTMLCanvasElement): unknown {
  return {
    canvas,
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    measureText: (text: string) => ({ width: text.length * 10 }),
    fillText: () => undefined,
    clearRect: () => undefined,
    getImageData: (_x: number, _y: number, width: number, height: number) => ({
      data: new Uint8ClampedArray(Math.max(1, Math.ceil(width) * Math.ceil(height)) * 4).fill(255),
    }),
  }
}

async function withPlainTextCanvas<T>(run: () => Promise<T>): Promise<T> {
  // Global for as long as axe.run takes: any canvas drawn meanwhile gets this stand-in too.
  const original = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function getContext(
    this: HTMLCanvasElement,
    contextId: string,
    ...rest: unknown[]
  ) {
    return contextId === '2d'
      ? plainTextContext(this)
      : (original as (...args: unknown[]) => unknown).call(this, contextId, ...rest)
  } as typeof original
  try {
    return await run()
  } finally {
    HTMLCanvasElement.prototype.getContext = original
  }
}

/**
 * Rules that cannot run in jsdom however the test is written, so their error is expected here,
 * but only that error. The nightly browser run (`e2e/accessibility.spec.ts`) is where they run.
 */
const NEEDS_A_BROWSER: Readonly<Record<string, (message: string) => boolean>> = {
  // Asks the browser what is drawn at a point; jsdom has no `document.elementFromPoint`.
  'aria-hidden-focus': message =>
    typeof document.elementFromPoint !== 'function' && /elementFromPoint/.test(message),
}

export interface AxeCheckOptions {
  /** `'serious'` (default): serious and critical violations only. `'any'`: every impact. */
  readonly impact?: 'serious' | 'any'
  /** Rule settings over the defaults (contrast off, Label in Name on). Say why in the test. */
  readonly rules?: axe.RuleObject
  /**
   * Run only these rules or tags. A RULE list overrides every `rules` setting, these defaults
   * included (axe 4.14), so name `label-content-name-mismatch` in the list to keep it.
   */
  readonly runOnly?: axe.RunOptions['runOnly']
  /** Reviewed findings to drop, on the elements they name only. */
  readonly accepted?: readonly AcceptedAxeFinding[]
}

/**
 * Runs axe over `container`. Returns the violations (serious and critical, or every impact), and
 * any rule axe could not run, as readable strings. An empty array is a pass.
 */
export async function axeViolations(
  container: Element,
  { impact = 'serious', rules = {}, runOnly, accepted = [] }: AxeCheckOptions = {},
): Promise<string[]> {
  const results = await withPlainTextCanvas(() => axe.run(container, {
    elementRef: true,
    ...(runOnly === undefined ? {} : { runOnly }),
    rules: {
      'color-contrast': { enabled: false },
      // On by default in axe 4.14. Named here so it stays on: it is the rule that catches F5.
      'label-content-name-mismatch': { enabled: true },
      ...rules,
    },
  }))
  // axe reports a rule that threw as "incomplete" with an `error`. Fail on it, so a rule can
  // never again be skipped without anyone seeing.
  const broken = results.incomplete
    .map(result => ({
      id: result.id,
      error: (result as { error?: { message?: unknown } }).error,
    }))
    .filter(({ error }) => error !== undefined)
    .map(({ id, error }) => ({ id, message: String(error?.message ?? 'unknown error') }))
    .filter(({ id, message }) => !(NEEDS_A_BROWSER[id]?.(message) ?? false))
    .map(({ id, message }) => `${id}: axe could not run this rule (${message})`)
  const isAccepted = (rule: string, element: Element | undefined): boolean =>
    element !== undefined
    && accepted.some(entry => entry.rule === rule && element.matches(entry.selector))
  const violations = results.violations
    .filter(violation =>
      impact === 'any' || violation.impact === 'serious' || violation.impact === 'critical')
    .map(violation => ({
      violation,
      nodes: violation.nodes.filter(node => !isAccepted(violation.id, node.element as Element)),
    }))
    .filter(({ nodes }) => nodes.length > 0)
    .map(({ violation, nodes }) =>
      `${violation.id}: ${violation.help} (${nodes.slice(0, 3).map(node => node.target.join(' ')).join(' | ')})`)
  return [...violations, ...broken]
}

/**
 * The usual check: no serious or critical violation, and every rule ran. `accepted` drops reviewed
 * findings on the elements it names.
 */
export async function seriousAxeViolations(
  container: Element,
  accepted: readonly AcceptedAxeFinding[] = [],
): Promise<string[]> {
  return axeViolations(container, { accepted })
}

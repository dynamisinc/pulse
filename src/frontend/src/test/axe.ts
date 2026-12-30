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
 * Rules that cannot run in jsdom however the test is written, so their error is expected here.
 * The nightly browser run (`e2e/accessibility.spec.ts`) is where they run.
 */
const NEEDS_A_BROWSER: Readonly<Record<string, () => boolean>> = {
  // Asks the browser what is drawn at a point; jsdom has no `document.elementFromPoint`.
  'aria-hidden-focus': () => typeof document.elementFromPoint !== 'function',
}

/**
 * A finding a person reviewed and accepted. Name the rule, the elements, and where the review is
 * written down. It covers only the elements the selector matches; the rule still runs on the rest.
 */
export interface AcceptedAxeFinding {
  readonly rule: string
  readonly selector: string
  readonly reviewed: string
}

/**
 * Runs axe over `container`. Returns the serious / critical violations, and any rule axe could not
 * run, as readable strings. `accepted` drops reviewed findings on the elements it names.
 */
export async function seriousAxeViolations(
  container: Element,
  accepted: readonly AcceptedAxeFinding[] = [],
): Promise<string[]> {
  const results = await withPlainTextCanvas(() => axe.run(container, {
    elementRef: true,
    rules: {
      'color-contrast': { enabled: false },
      // On by default in axe 4.14. Named here so it stays on: it is the rule that catches F5.
      'label-content-name-mismatch': { enabled: true },
    },
  }))
  // axe reports a rule that threw as "incomplete" with an `error`. Fail on it, so a rule can
  // never again be skipped without anyone seeing.
  const broken = results.incomplete
    .filter(result => (result as { error?: unknown }).error !== undefined)
    .filter(result => !(NEEDS_A_BROWSER[result.id]?.() ?? false))
    .map(result => `${result.id}: axe could not run this rule (${String(
      ((result as { error?: { message?: string } }).error)?.message ?? 'unknown error',
    )})`)
  const isAccepted = (rule: string, element: Element | undefined): boolean =>
    element !== undefined
    && accepted.some(entry => entry.rule === rule && element.matches(entry.selector))
  const violations = results.violations
    .filter(violation => violation.impact === 'serious' || violation.impact === 'critical')
    .map(violation => ({
      violation,
      nodes: violation.nodes.filter(node => !isAccepted(violation.id, node.element as Element)),
    }))
    .filter(({ nodes }) => nodes.length > 0)
    .map(({ violation, nodes }) =>
      `${violation.id}: ${violation.help} (${nodes.slice(0, 3).map(node => node.target.join(' ')).join(' | ')})`)
  return [...violations, ...broken]
}

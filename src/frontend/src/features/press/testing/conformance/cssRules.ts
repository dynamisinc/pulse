/**
 * features/press/testing/conformance/cssRules.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY (story 15). jsdom does no layout, so "no horizontal scroll at 360px" is pinned from
 * the stylesheet TEXT. These rules are a tripwire, not a layout proof: the real 360px check is a
 * BROWSER check. LIFT TARGET: channels-foundation 20. Never import from app code.
 */

export const PHONE_WIDTH_PX = 360

/** Pixels per unit on the phone: `vw` is 1% of 360px, so more than 100vw is too wide. */
const UNIT_PX: Readonly<Record<string, number>> = { px: 1, rem: 16, em: 16, ch: 8, vw: 3.6 }
const px = (value: string, unit: string): number => Number(value) * (UNIT_PX[unit] ?? 1)

/**
 * The stylesheet without comments and without the `@media` blocks that start above 360px
 * (`min-width` greater than the phone width). Every other block applies on a phone.
 */
export function phoneCss(css: string): string {
  const text = css.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
  let out = ''
  let at = 0
  const wider = /@media[^{]*min-width:\s*(\d*\.?\d+)(px|rem|em)[^{]*\{/g
  for (const match of text.matchAll(wider)) {
    if (match.index < at || px(match[1] ?? '0', match[2] ?? 'px') <= PHONE_WIDTH_PX) continue
    out += text.slice(at, match.index)
    let depth = 1
    let end = match.index + match[0].length
    while (end < text.length && depth > 0) {
      if (text[end] === '{') depth += 1
      else if (text[end] === '}') depth -= 1
      end += 1
    }
    at = end
  }
  return out + text.slice(at)
}

/**
 * Phone-width declarations that force more than 360px: a literal `width` / `min-width` /
 * `inline-size` / `min-inline-size` / `flex-basis` (also in the `flex` shorthand), or fixed grid
 * tracks (`repeat(n, ...)` expanded) that add up to more. `max-width` is fine. `ch` counts as
 * about 8px.
 */
export function wideFixedWidths(css: string): string[] {
  const found: string[] = []
  const rules = phoneCss(css)
  for (const match of rules.matchAll(
    // eslint-disable-next-line @stylistic/max-len
    /(?<![-\w])(width|min-width|inline-size|min-inline-size|flex-basis):\s*(\d*\.?\d+)(px|rem|em|ch|vw)\b/g,
  )) {
    if (px(match[2] ?? '0', match[3] ?? 'px') > PHONE_WIDTH_PX) found.push(match[0])
  }
  // `flex: 0 0 420px`: the one length in the shorthand is its basis.
  for (const match of rules.matchAll(/(?<![-\w])flex:\s*([^;}]+)/g)) {
    const basis = /(\d*\.?\d+)(px|rem|em|ch|vw)\b/.exec(match[1] ?? '')
    if (basis !== null && px(basis[1] ?? '0', basis[2] ?? 'px') > PHONE_WIDTH_PX) {
      found.push(match[0])
    }
  }
  const grid = /(?<![-\w])grid-(?:template|auto)-columns:\s*([^;}]+)/g
  for (const match of rules.matchAll(grid)) {
    // `minmax(0, 740px)` can shrink to nothing, so it counts as nothing.
    const tracks = (match[1] ?? '')
      .replace(
        /repeat\(\s*(\d+)\s*,((?:[^()]|\([^()]*\))*)\)/g,
        (_all, count: string, track: string) => `${track} `.repeat(Number(count)),
      )
      .replace(/minmax\(\s*0[^)]*\)/g, '')
    const total = Array.from(tracks.matchAll(/(\d*\.?\d+)(px|rem|em|ch|vw)\b/g))
      .reduce((sum, t) => sum + px(t[1] ?? '0', t[2] ?? 'px'), 0)
    if (total > PHONE_WIDTH_PX) found.push(match[0])
  }
  return found
}

/** The phone-width declarations of every rule whose selector list names exactly `selector`. */
export function declarationsFor(css: string, selector: string): string {
  return Array.from(phoneCss(css).matchAll(/([^{}]+)\{([^{}]*)\}/g))
    .filter(rule => (rule[1] ?? '').split(',').some(part => part.trim() === selector))
    .map(rule => rule[2] ?? '')
    .join('\n')
}

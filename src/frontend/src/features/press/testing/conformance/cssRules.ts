/**
 * features/press/testing/conformance/cssRules.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY (story 15). jsdom does no layout, so "no horizontal scroll at 360px" is pinned from
 * the stylesheet TEXT. These rules are a tripwire, not a layout proof: the real 360px check is a
 * BROWSER check. LIFT TARGET: channels-foundation 20. Never import from app code.
 */

export const PHONE_WIDTH_PX = 360

/** The stylesheet without comments and without `@media (min-width: ...)` blocks (wider only). */
export function phoneCss(css: string): string {
  const text = css.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
  let out = ''
  let at = 0
  for (const match of text.matchAll(/@media[^{]*min-width[^{]*\{/g)) {
    if (match.index < at) continue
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

const px = (value: string, unit: string): number =>
  Number(value) * (unit === 'px' ? 1 : 16)

/**
 * Phone-width declarations that force more than 360px: a literal `width` / `min-width` /
 * `flex-basis`, or fixed grid tracks that add up to more. `max-width` is fine.
 */
export function wideFixedWidths(css: string): string[] {
  const found: string[] = []
  const rules = phoneCss(css)
  for (const match of rules.matchAll(
    /(?<![-\w])(width|min-width|flex-basis):\s*(\d*\.?\d+)(px|rem|em)\b/g,
  )) {
    if (px(match[2] ?? '0', match[3] ?? 'px') > PHONE_WIDTH_PX) found.push(match[0])
  }
  for (const match of rules.matchAll(/(?<![-\w])grid-template-columns:\s*([^;}]+)/g)) {
    // `minmax(0, 740px)` can shrink to nothing, so it counts as nothing.
    const tracks = (match[1] ?? '').replace(/minmax\(\s*0[^)]*\)/g, '')
    const total = Array.from(tracks.matchAll(/(\d*\.?\d+)(px|rem|em)\b/g))
      .reduce((sum, t) => sum + px(t[1] ?? '0', t[2] ?? 'px'), 0)
    if (total > PHONE_WIDTH_PX) found.push(match[0])
  }
  return found
}

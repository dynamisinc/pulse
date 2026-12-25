/**
 * Story 18 (#782) test helper: whether a `<style>` still in the document hides `element`. Not
 * `getComputedStyle` / `document.styleSheets`: jsdom keeps the sheet of a `<style>` removed along
 * with its parent, so an earlier test's rules would still apply.
 */
export function hiddenBySheet(element: Element): boolean {
  return [...document.querySelectorAll('style')].some(style =>
    [...(style.sheet?.cssRules ?? [])].some(rule =>
      rule instanceof CSSStyleRule &&
      rule.style.getPropertyValue('display') === 'none' &&
      element.matches(rule.selectorText)))
}

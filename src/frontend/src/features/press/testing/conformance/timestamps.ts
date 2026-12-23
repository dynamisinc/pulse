/**
 * features/press/testing/conformance/timestamps.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY (story 15; COR-053). Collects EVERY time-like string a rendered surface carries, so
 * a test can compare the whole set with the scenario-time values it expects: a wall-clock or
 * browser-zone stamp added anywhere shows up as an unexpected entry.
 *
 * It reads visible and screen-reader text, the attributes a person is told (`aria-label`,
 * `title`) and the machine-readable ones (`datetime`, a date input's `value` / `min`).
 * LIFT TARGET: channels-foundation 20. Never import from app code.
 */

const MONTH = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*'

const PATTERNS: readonly RegExp[] = [
  new RegExp(`\\b${MONTH}\\.? \\d{1,2}\\b(?:, \\d{4})?`, 'gi'),
  /\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?/g,
  /(?<![\dT:+-])\d{1,2}:\d{2}(?:\s?[AP]M\b)?/g,
  /\b\d+\s?(?:[smhd]|min|mins|minutes?|hours?|days?) ago\b|\bjust now\b/gi,
  /\bin (?:under a minute|\d+d(?: \d+h)?|\d+h(?: \d+m)?|\d+m)\b/g,
]

const ATTRIBUTES = ['datetime', 'aria-label', 'title', 'min', 'value'] as const

function textsOf(root: Element): string[] {
  const texts: string[] = []
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    texts.push(node.textContent ?? '')
  }
  for (const element of root.querySelectorAll('*')) {
    for (const name of ATTRIBUTES) {
      const value = name === 'value' && element instanceof HTMLInputElement
        ? element.value
        : element.getAttribute(name)
      if (value) texts.push(value)
    }
  }
  return texts
}

/** The sorted, de-duplicated time-like strings under `root`. */
export function timestampsIn(root: Element): string[] {
  const found = new Set<string>()
  for (const text of textsOf(root)) {
    const plain = text.replace(/[\u00a0\u202f]/g, ' ')
    for (const pattern of PATTERNS) {
      for (const match of plain.matchAll(pattern)) found.add(match[0])
    }
  }
  return [...found].sort()
}

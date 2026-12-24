/**
 * features/press/testing/conformance/timestamps.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY (story 15; COR-053). Collects the time-like strings a rendered surface carries, so a
 * test can compare the whole set with the scenario-time values it expects: a wall-clock or
 * browser-zone stamp in one of the shapes below shows up as an unexpected entry.
 *
 * LIMIT. It knows English shapes only, one text node or attribute at a time. Not collected: a bare
 * year or weekday; "now", "today", "tonight" and "this week" / "this <unit>" (what
 * `RelativeTimeFormat` says with `numeric: 'auto'`, and ordinary release copy); a lower-case
 * month; a time split across elements; other locales. The source rules are the second net.
 *
 * It reads visible and screen-reader text, the attributes a person is told (`aria-label`,
 * `title`) and the machine-readable ones (`datetime`, a date input's `value` / `min`).
 * LIFT TARGET: channels-foundation 20. Never import from app code.
 */

/**
 * Month names as formatters print them, "Dec" or "DEC". Never lower case, so the verb in
 * "Route 6 may reopen" is not read as May. The month patterns therefore take no `i` flag.
 */
const MONTHS = [
  'Jan(?:uary)?', 'Feb(?:ruary)?', 'Mar(?:ch)?', 'Apr(?:il)?', 'May', 'June?', 'July?',
  'Aug(?:ust)?', 'Sep(?:t(?:ember)?)?', 'Oct(?:ober)?', 'Nov(?:ember)?', 'Dec(?:ember)?',
]
const MONTH = `(?:${MONTHS.flatMap(month => [month, month.toUpperCase()]).join('|')})\\b`
const UNIT = '(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)'

const PATTERNS: readonly RegExp[] = [
  // "Dec 2", "December 2, 2026"
  new RegExp(`\\b${MONTH}\\.? \\d{1,2}\\b(?:, \\d{4})?`, 'g'),
  // "19 July 2031", "19 Jul"
  new RegExp(`\\b\\d{1,2} ${MONTH}(?:\\.? \\d{4})?`, 'g'),
  // "7/19/2031"
  /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g,
  // ISO dates and instants
  /\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?/g,
  // Clock times, both ends of "10:05-10:20"; not the inside or the offset of an ISO instant.
  /(?<![\d:T])(?<!T[\d:.]+[+-])\d{1,2}:\d{2}(?:\s?[AP]M\b)?/g,
  // "6 PM", "6pm"
  /(?<![\d:])\b\d{1,2}\s?[ap]\.?m\.?(?![a-z])/gi,
  // "3h ago", "2 weeks ago", "an hour ago", "just now"
  new RegExp(`\\b(?:\\d+\\s?(?:[smhd]|${UNIT})|an? (?:few )?${UNIT}) ago\\b|\\bjust now\\b`, 'gi'),
  // "waiting 12m", "waiting 2h 5m", "waiting 1d 3h" (the approval gate)
  /\bwaiting (?:\d+d(?: \d+h)?|\d+h(?: \d+m)?|\d+m)\b/g,
  // "in 19m", "in 2 days"
  /\bin (?:under a minute|\d+d(?: \d+h)?|\d+h(?: \d+m)?|\d+m)\b/g,
  new RegExp(`\\bin (?:\\d+|an?|a few) ${UNIT}\\b`, 'gi'),
  /\b(?:yesterday|tomorrow|(?:last|next) (?:week|month|year))\b/gi,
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

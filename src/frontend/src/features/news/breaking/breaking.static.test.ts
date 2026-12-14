/**
 * Story 07 static guards over the slot's own sources: no animation anywhere (a rotated flag is a
 * static tilt), nothing assertive, no raw HTML sink, no shell / alert-bar / theme import.
 */
import { describe, expect, it } from 'vitest'

import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(__dirname)
const SOURCES: Record<string, string> = Object.fromEntries(
  fs.readdirSync(DIR)
    .filter(name => /\.(ts|tsx|css)$/.test(name))
    .filter(name => !/\.test\.tsx?$/.test(name) && name !== 'breakingTestUtils.tsx')
    .map(name => [name, fs.readFileSync(path.join(DIR, name), 'utf8')]),
)

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
}

describe('breaking sources', () => {
  it('finds the slot files (non-vacuous)', () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThanOrEqual(7)
  })

  it.each(Object.entries(SOURCES))('%s: nothing animated, assertive or raw-HTML', (file, source) => {
    const body = code(source)
    expect(body).not.toMatch(/@keyframes|animation|transition/)
    expect(body).not.toMatch(/assertive|role=["']alert["']/)
    expect(body).not.toMatch(/dangerouslySetInnerHTML|innerHTML|SanitizedBody/)
    expect(body, file).not.toMatch(/participant-shell|AlertBar|useAlerts/)
  })
})

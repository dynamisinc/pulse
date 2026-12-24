/**
 * Static guards (exercise-portal story 16): the surface is a staff surface. No participant-world
 * import (the PC-3 `portal/contract`, world-neutral types and guards, is the one exception), no
 * raw MUI buttons or text fields, no MUI icons, and no client telemetry (a staff screen must never
 * report a participant event such as `portal_view`).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, it, expect } from 'vitest'

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.tsx?$/.test(name) && !/\.test\.|TestKit|TestUtils/i.test(name) ? [path] : []
  })
}

const files = sources(resolve(process.cwd(), 'src/features/controller/portalSetup'))
const read = (path: string) => readFileSync(path, 'utf8')
const imports = (text: string) =>
  [...text.matchAll(/(?:from\s+|import\(\s*)'([^']+)'/g)].map(match => match[1] ?? '')

const PARTICIPANT = [
  /features\/portal(?!\/contract$)/,
  /features\/(social|news|participant-shell)(\/|$)/,
  /features\/channels(?!\/contract$)/,
  /\/skin(\/|$)/,
]

describe('portal setup is a staff surface', () => {
  it('imports nothing from the participant world', () => {
    expect(files.length).toBeGreaterThan(8)
    for (const file of files) {
      const bad = imports(read(file)).filter(from => PARTICIPANT.some(rule => rule.test(from)))
      expect(bad, file).toEqual([])
    }
  })

  it('takes buttons and text fields from COBRA, and no MUI icons', () => {
    for (const file of files) {
      const text = read(file)
      expect(imports(text).filter(from => from.startsWith('@mui/icons')), file).toEqual([])
      expect(imports(text).filter(from => /^@mui\/material\/(Button|TextField)/.test(from)), file)
        .toEqual([])
      const fromMui = [...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'@mui\/material'/g)]
        .flatMap(match => (match[1] ?? '').split(',').map(name => name.trim()))
      expect(fromMui.filter(name => /Button$|TextField$/.test(name)), file).toEqual([])
    }
  })

  it('emits no client telemetry', () => {
    for (const file of files) {
      expect(imports(read(file)).filter(from => from.includes('telemetry')), file).toEqual([])
      expect(read(file), file).not.toMatch(/emitTelemetry|emitEvent/)
    }
  })
})

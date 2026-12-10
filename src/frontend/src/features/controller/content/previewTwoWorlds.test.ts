/**
 * features/controller/content/previewTwoWorlds.test.ts
 * ---------------------------------------------------------------------------
 * Two-worlds scan for "Preview as participant" (story 17, COR-041). Reads the REAL source of the
 * participant-world preview (Vite `?raw`) and fails if it imports the COBRA theme, staff styled
 * components, staff tokens, MUI, or the staff folders around it; and checks it styles through its
 * own CSS Module
 * (the module's `--pulse-skin-*` variables are owned by the skin system's tests). The mirror rule
 * (the staff folder
 * must not carry participant skins) is the staff pane's, whose source must not import skins itself.
 */
import { describe, expect, it } from 'vitest'
import previewSource from './ParticipantContentPreview.tsx?raw'
import paneSource from './ContentPreviewPane.tsx?raw'

function specifiersOf(source: string): string[] {
  const found: string[] = []
  for (const match of source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
    if (match[1]) found.push(match[1])
  }
  return found
}

describe('ParticipantContentPreview (participant world)', () => {
  const specs = specifiersOf(previewSource)

  it('imports no COBRA theme, staff styled components or MUI', () => {
    for (const spec of specs) {
      expect(spec).not.toMatch(/^@\/theme/)
      expect(spec).not.toMatch(/styledComponents|cobra/i)
      expect(spec).not.toMatch(/^@mui\//)
      expect(spec).not.toMatch(/^@emotion\//)
    }
  })

  it('imports no staff console chrome or staff-only module', () => {
    for (const spec of specs) {
      expect(spec).not.toMatch(/consoleChrome|consoleTouch|\.\.\/access|runSheet|staffShell/)
      expect(spec).not.toMatch(/^@\/features\/controller/)
    }
  })

  it('reads only channel primitives, skin and contract from the channels feature', () => {
    const channelSpecs = specs.filter(spec => spec.startsWith('@/features/'))
    for (const spec of channelSpecs) expect(spec).toMatch(/^@\/features\/channels\//)
  })

  it('has no raw HTML injection and no wall-clock formatting', () => {
    expect(previewSource).not.toMatch(/dangerouslySetInnerHTML/)
    expect(previewSource).not.toMatch(/publishedWallClock|toLocale(Date|Time)?String/)
  })

  it('styles through its own CSS Module, not staff sx / theme tokens', () => {
    expect(previewSource).toMatch(/ParticipantContentPreview\.module\.css/)
    expect(previewSource).not.toMatch(/\bsx=|useTheme|palette\./)
  })
})

describe('ContentPreviewPane (staff frame)', () => {
  it('does not import a skin or reach into participant theming itself', () => {
    expect(paneSource).not.toMatch(/features\/channels\/skin/)
    expect(paneSource).not.toMatch(/dangerouslySetInnerHTML/)
  })
})

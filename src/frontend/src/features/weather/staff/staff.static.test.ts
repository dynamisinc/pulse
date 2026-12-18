/**
 * Weather story 11, AC "Staff world, inject, access": every file under `features/weather/staff` is
 * the STAFF world. It uses COBRA (`@/theme/styledComponents`), never a raw MUI `Button` /
 * `TextField` (the news editor's rule), no MUI icons (FontAwesome only), no raw HTML injection, no
 * `any`. The participant preview bodies the editors frame live OUTSIDE this folder
 * (`components/preview`), where `weather.static.test.ts` and `twoWorldsSeparation.test.ts` ban
 * COBRA and MUI, so the two worlds meet only through the framed render.
 */
import { describe, expect, it } from 'vitest'
import { readSrcFile } from '@/test/readSource'
import { extractImportSpecifiers } from '@/test/twoWorlds'

const SOURCES = import.meta.glob(['./**/*.{ts,tsx}', '!./**/*.test.{ts,tsx}', '!./staffTestKit.tsx'], {
  query: '?raw', import: 'default', eager: true,
}) as Record<string, string>
const files = Object.entries(SOURCES)

const code = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

describe('weather staff folder: static rules', () => {
  it('scans the editors, models, services and delivery block', () => {
    const paths = files.map(([path]) => path)
    expect(paths).toEqual(expect.arrayContaining([
      './register.ts', './ProductEditor.tsx', './ForecastEditor.tsx',
      './deliveryOptions/DeliveryOptions.tsx', './model/productModel.ts',
      './services/issueUpdate.ts', './components/FollowUpActions.tsx',
      './zones/ZoneAdminPanel.tsx', './zones/ZoneFormDialog.tsx', './zones/useZoneAdmin.ts',
    ]))
  })

  it.each(files)('%s uses no MUI icons and no raw MUI Button or TextField', (_path, source) => {
    for (const specifier of extractImportSpecifiers(source)) {
      expect(specifier).not.toMatch(/^@mui\/icons-material/)
    }
    const muiImport = /import\s*\{([^}]*)\}\s*from\s*'@mui\/material(?:\/[^']*)?'/g
    const imports = [...source.matchAll(muiImport)]
    for (const match of imports) {
      const names = (match[1] ?? '').split(',').map(part => part.trim().replace(/\s+as\s+.*/, ''))
      for (const banned of ['Button', 'IconButton', 'TextField', 'Select', 'Checkbox', 'Radio']) {
        expect(names, `${banned} must come from COBRA`).not.toContain(banned)
      }
    }
  })

  it.each(files)('%s writes no raw HTML and no `any`', (_path, source) => {
    const body = code(source)
    expect(body).not.toMatch(/dangerouslySetInnerHTML|innerHTML|outerHTML/)
    expect(body).not.toMatch(/:\s*any\b|\bas any\b|<any>/)
  })

  it('the editors are built from COBRA components', () => {
    for (const path of ['./ProductEditor.tsx', './ForecastEditor.tsx', './components/NativeSelect.tsx']) {
      const source = SOURCES[path] ?? ''
      expect(source, path).toMatch(/@\/theme\/styledComponents|ContentButton/)
    }
  })

  it('the preview bodies the editors frame are participant-world files outside this folder', () => {
    for (const path of [
      'features/weather/components/preview/ProductPreview.tsx',
      'features/weather/components/preview/ForecastPreview.tsx',
    ]) {
      const specifiers = extractImportSpecifiers(readSrcFile(path))
      for (const specifier of specifiers) {
        expect(specifier).not.toMatch(/^@\/theme|styledComponents|^@mui\//)
      }
    }
  })

  it('no staff file reads Date.now for anything shown as exercise time (scenario clock only)', () => {
    for (const [path, source] of files) {
      expect(code(source), path).not.toMatch(/\bDate\s*\.\s*now\b/)
    }
  })
})

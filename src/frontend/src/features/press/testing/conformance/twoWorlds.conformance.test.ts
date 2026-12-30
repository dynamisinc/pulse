/**
 * Story 15 (#751) "two worlds": a lint/import gate. Press participant code imports no COBRA
 * theme, staff styled components or MUI icons; a staff press editor imports no participant skin.
 * Failures name the file. `press.static.test.ts` (story 07) also bans MUI component packages.
 *
 * ADDING A STAFF PRESS SURFACE (story 10 approval desk): one entry in
 * `STAFF_PRESS_SURFACES`. New participant files under `features/press/**` are picked up alone.
 */
import { describe, expect, it } from 'vitest'
import {
  PARTICIPANT_BANNED_IMPORTS,
  PREVIEW_BANNED_IMPORTS,
  codeOf,
  findImports,
  staffBannedImports,
  type Sources,
} from './sourceRules'

const PRESS = import.meta.glob(
  ['/src/features/press/**/*.{ts,tsx}', '!/src/features/press/**/*.test.{ts,tsx}'],
  { query: '?raw', import: 'default', eager: true },
) as Sources

const STAFF_PRESS_SURFACES: ReadonlyArray<{ name: string, sources: Sources }> = [
  {
    name: 'console release editor (story 13)',
    sources: import.meta.glob(
      [
        '/src/features/controller/content/editors/release/**/*.{ts,tsx}',
        '!/src/features/controller/**/*.test.{ts,tsx}',
      ],
      { query: '?raw', import: 'default', eager: true },
    ) as Sources,
  },
  {
    name: 'console approval settings (story 14)',
    sources: import.meta.glob(
      [
        '/src/features/controller/pressSettings/**/*.{ts,tsx}',
        '!/src/features/controller/**/*.test.{ts,tsx}',
      ],
      { query: '?raw', import: 'default', eager: true },
    ) as Sources,
  },
]

/** Every staff tree: none may pull in press participant UI, listed above or not. */
const STAFF_TREES = import.meta.glob(
  [
    '/src/features/{controller,evaluator,planner,staff,staffShell}/**/*.{ts,tsx}',
    '!/src/features/**/*.test.{ts,tsx}',
  ],
  { query: '?raw', import: 'default', eager: true },
) as Sources

describe('the rules catch what they claim to', () => {
  const from = (file: string, specifier: string) => ({ [file]: `import x from '${specifier}'` })
  const participant = '/src/features/press/wire/A.tsx'
  const staff = '/src/features/controller/content/editors/release/A.tsx'

  it.each([
    '@/theme/styledComponents',
    '@/theme/cobraTheme',
    '../../../theme/CobraStyles',
    '@mui/icons-material/Add',
    '@mui/material',
    '@mui/material/Button',
    '@mui/system',
    '@mui/x-date-pickers',
    '@/features/controller/console',
    '../../controller/content/ContentStatusChip',
    '@/features/evaluator',
    '../../planner/x',
    '@/features/exerciseLifecycleAdmin',
  ])('participant code may not import %s', specifier => {
    expect(findImports(from(participant, specifier), PARTICIPANT_BANNED_IMPORTS))
      .toEqual([`${participant}: ${specifier}`])
  })

  // One per staff-only folder, spelt out here so that dropping one from the rule fails.
  it.each([
    '@/features/controller',
    '@/features/evaluator/EvaluatorDashboardRoute',
    '@/features/exerciseLifecycleAdmin/pages/ExerciseManagementPage',
    '@/features/home',
    '@/features/liveAi',
    '@/features/orgDirectory',
    '@/features/participantAdmin',
    '@/features/personaLibrary/paths',
    '@/features/planner',
    '@/features/readyScenarios',
    '@/features/staff',
    '@/features/staffAccount/components/StaffAccountMenu',
    '@/features/staffPasswordReset/resetFragment',
    '@/features/staffShell/StaffShellFrame',
    '../../staffShell/previewContext',
    '@/features/weather/staff/register',
  ])('participant code may not import the staff-only %s', specifier => {
    expect(findImports(from(participant, specifier), PARTICIPANT_BANNED_IMPORTS))
      .toEqual([`${participant}: ${specifier}`])
  })

  const previewFile = '/src/features/staffShell/components/A.tsx'

  it.each([
    '../previewChannelsEvil',
    '../previewRouter/x',
    './StaffHeader',
    '@/features/staffShell',
    '@/features/staff',
    '@/features/orgDirectory',
  ])('the participant preview may not import %s', specifier => {
    expect(findImports(from(previewFile, specifier), PREVIEW_BANNED_IMPORTS))
      .toEqual([`${previewFile}: ${specifier}`])
  })

  it.each([
    '../previewContext',
    '../previewRouter',
    '../previewChannels',
  ])('the participant preview may import its neighbour %s', specifier => {
    expect(findImports(from(previewFile, specifier), PREVIEW_BANNED_IMPORTS)).toEqual([])
  })

  it.each([
    '@/features/press/composer/sheet',
    '../../../../press/shared/press.module.css',
    '@/features/press',
    '@/features/channels/skin',
    '@/features/channels/skin/tokens/wire-room',
  ])('a staff editor may not import %s', specifier => {
    expect(findImports(from(staff, specifier), staffBannedImports('press'))).toHaveLength(1)
  })

  // Quotes are added at run time: `staffShell/twoWorldsSeparation.test.ts` reads this file's
  // text too, and would take a literal offender written here for a real import.
  const q = String.fromCharCode(39)
  const tick = String.fromCharCode(96)

  it.each([
    ['a template-literal dynamic import', `import(${tick}@/theme/styledComponents${tick})`],
    ['a glob', `import.meta.glob(${q}@/theme/**/*.ts${q})`],
    ['a later glob array entry', `import.meta.glob([${q}./a.ts${q}, ${q}../../../theme/*.ts${q}])`],
    ['a root-absolute glob', `import.meta.glob<string>(${q}/src/theme/*.ts${q}, { eager: true })`],
    ['a root-absolute import', `import x from ${q}/src/theme/cobraTheme${q}`],
    ['a template-literal glob', `import.meta.glob(${tick}@/theme/**/*.ts${tick})`],
    ['a template-literal glob array', `import.meta.glob([${tick}@/theme/*.ts${tick}])`],
    ['a generic glob with parentheses',
      `import.meta.glob<Record<string, () => Promise<unknown>>>(${q}@/theme/*.ts${q})`],
    ['a glob typed with an object', `import.meta.glob<{ default: string }>(${q}@/theme/*.ts${q})`],
    ['a glob typed with a quoted literal',
      `import.meta.glob<{ kind: ${q}a${q} }>(${q}@/theme/*.ts${q})`],
  ])('participant code is caught through %s', (_name, source) => {
    expect(findImports({ [participant]: source }, PARTICIPANT_BANNED_IMPORTS)).toHaveLength(1)
  })

  it('a glob exclusion is not an import', () => {
    const source = "import.meta.glob(['./**/*.ts', '!./staff/**'])"
    expect(findImports({ [participant]: source }, PARTICIPANT_BANNED_IMPORTS)).toEqual([])
  })

  it('a staff editor may read the press contract', () => {
    for (const spec of ['@/features/press/contract', '../../../../press/contract/vocabulary']) {
      expect(findImports(from(staff, spec), staffBannedImports('press'))).toEqual([])
    }
  })
})

describe('features/press/** (participant)', () => {
  it('scans a real set of files', () => {
    expect(Object.keys(PRESS).length).toBeGreaterThan(40)
  })

  it('imports no COBRA theme, staff module or MUI', () => {
    // The one exemption: the channel's own neutral theme, which keeps the app's (COBRA) theme
    // out of the participant subtree. Listed exactly, so it cannot go stale or widen.
    expect(findImports(PRESS, PARTICIPANT_BANNED_IMPORTS))
      .toEqual(['/src/features/press/skin/OuterThemeRoot.tsx: @mui/material/styles'])
  })

  it('the exempted file takes only ThemeProvider and createTheme from MUI', () => {
    const source = PRESS['/src/features/press/skin/OuterThemeRoot.tsx'] ?? ''
    expect(source.match(/^.*['"]@mui\/.*$/gm)?.map(line => line.trim()))
      .toEqual(["import { ThemeProvider, createTheme } from '@mui/material/styles'"])
    // And gives out only its wrapper: nothing of MUI is re-exported through it, as an export
    // or as a property of the wrapper.
    const exported = source.match(/^export\b.*$/gm) ?? []
    expect(exported).toHaveLength(1)
    expect(exported[0]).toMatch(/^export function OuterThemeRoot\(/)
    const code = codeOf(source)
    expect(code).not.toMatch(/^OuterThemeRoot\./m)
    // The import and the opening and closing tags; the import and the one call.
    expect(code.match(/\bThemeProvider\b/g)).toHaveLength(3)
    expect(code.match(/\bcreateTheme\b/g)).toHaveLength(2)
    // The theme object is built once and handed to the provider, nowhere else.
    expect(code.match(/\bOUTER_THEME\b/g)).toHaveLength(2)
  })
})

describe.each(STAFF_PRESS_SURFACES)('$name (staff)', ({ sources }) => {
  it('scans a real set of files', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(3)
  })

  it('imports no participant skin or press participant module', () => {
    expect(findImports(sources, staffBannedImports('press'))).toEqual([])
  })
})

/**
 * The PARTICIPANT half of "Preview as participant", which lives under `staffShell/` and mounts the
 * real press channel inside the staff frame. Listed file by file and import by import.
 */
const PREVIEW_HOST = '/src/features/staffShell/components/PreviewChannelHost.tsx'
const PREVIEW_LOADER = '/src/features/staffShell/previewChannels.ts'
/** The rest of that half: held to the same rules, though they import nothing from press. */
const PREVIEW_ROUTER = '/src/features/staffShell/previewRouter.tsx'
const PREVIEW_CONTEXT = '/src/features/staffShell/previewContext.ts'
const PREVIEW_IMPORTS = [
  `${PREVIEW_HOST}: @/features/press/routeTable`,
  `${PREVIEW_LOADER}: @/features/press/PressChannel`,
  `${PREVIEW_LOADER}: @/features/press/skin`,
]

describe('every staff tree', () => {
  it('imports nothing from features/press but its contract, bar the participant preview', () => {
    expect(Object.keys(STAFF_TREES).length).toBeGreaterThan(50)
    const banned = [/^@\/features\/press(?!\/contract(\/|$))(\/|$)/]
    expect([...findImports(STAFF_TREES, banned)].sort()).toEqual(PREVIEW_IMPORTS)
  })

  it('the exempted preview files are held to the participant import rules', () => {
    const preview = Object.fromEntries(
      [PREVIEW_HOST, PREVIEW_LOADER, PREVIEW_ROUTER, PREVIEW_CONTEXT]
        .map(file => [file, STAFF_TREES[file] ?? '']),
    )
    expect(Object.values(preview).filter(source => source === '')).toEqual([])
    expect(findImports(preview, PREVIEW_BANNED_IMPORTS)).toEqual([])
  })
})

/**
 * features/controller/portalSetup/PortalSetupRoute.preview.test.tsx
 * ---------------------------------------------------------------------------
 * "Preview as participant" from Portal setup (exercise-portal story 24): it opens
 * on the Portal, the page stays MOUNTED behind it (typed input and scroll come
 * back), the strip says saved settings are shown, and the portal is read again on
 * every opening. The real staff frame is used, so a remount of the work area
 * would fail here; only the header and toolstrip are stand-ins.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, beforeAll } from 'vitest'
import { SessionProvider } from '@/core/auth'
import { useExerciseScopeRefresh } from '@/core/exerciseContext'
import { resolveExerciseContext } from '@/core/exerciseContext/exerciseContextResolver'
import { api } from '@/core/services/api'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { PortalSetupRoute } from './PortalSetupRoute'
import { resetPortalSetupMock } from './portalSetupMock'

vi.mock('@/features/staffShell/components/StaffHeader', () => ({
  StaffHeader: ({ onTogglePreview }: { onTogglePreview?: () => void }) => (
    <button type="button" onClick={onTogglePreview}>Preview as participant</button>
  ),
}))
vi.mock('@/features/staffShell/components/Toolstrip', () => ({ Toolstrip: () => null }))
vi.mock('@/core/exerciseContext/exerciseContextResolver', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/core/exerciseContext/exerciseContextResolver')>()
  return { ...actual, resolveExerciseContext: vi.fn(actual.resolveExerciseContext) }
})

function Switcher() {
  const refresh = useExerciseScopeRefresh()
  return <button type="button" onClick={() => { void refresh() }}>Switch exercise</button>
}

beforeEach(() => resetPortalSetupMock())
afterEach(() => vi.restoreAllMocks())

const NOTICE = 'Showing saved settings. Your unsaved changes are not included.'

async function open() {
  renderRunSheet(<SessionProvider><PortalSetupRoute /></SessionProvider>)
  return await screen.findByRole('textbox', { name: /^City/ }) as HTMLInputElement
}
const toggle = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Preview as participant' }))
const exit = () => fireEvent.click(screen.getByTestId('preview-exit'))
const portalShown = () => screen.findByTestId('portal-masthead', {}, { timeout: 5000 })

// The host loads the portal on demand. Fetch it once up front, so a busy full run does not
// spend a test's timeout transforming it.
beforeAll(async () => {
  await import('@/features/portal/PortalChannel')
}, 60_000)

describe('Portal setup preview', () => {
  it('opens on the Portal and keeps unsaved input and scroll for Exit', async () => {
    const city = await open()
    fireEvent.change(city, { target: { value: 'Typed, not saved' } })
    const workArea = screen.getByTestId('staff-shell-work-area')
    workArea.scrollTop = 240
    fireEvent.scroll(workArea)

    toggle()
    await portalShown()
    expect(screen.getByRole('radio', { name: 'Portal' })).toBeChecked()
    expect(screen.getByTestId('preview-unsaved')).toHaveTextContent(NOTICE)
    expect(screen.getByTestId('preview-kept-surface')).not.toBeVisible()
    expect(screen.getByTestId('preview-kept-surface')).toHaveAttribute('inert')
    expect(screen.getByTestId('portal-masthead')).not.toHaveTextContent('Typed, not saved')
    expect(workArea.scrollTop).toBe(0)

    exit()
    expect(screen.getByRole('textbox', { name: /^City/ })).toBe(city)
    expect(city).toHaveValue('Typed, not saved')
    expect(city).toBeVisible()
    expect(workArea.scrollTop).toBe(240)
  })

  it('shows no unsaved notice with nothing typed', async () => {
    await open()
    toggle()
    await portalShown()
    expect(screen.queryByTestId('preview-unsaved')).not.toBeInTheDocument()
  })

  it('reports an open resource editor\'s changes, and nothing while it has none', async () => {
    await open()
    fireEvent.click(await screen.findByTestId('resource-add'))
    toggle()
    await portalShown()
    expect(screen.queryByTestId('preview-unsaved')).not.toBeInTheDocument()

    exit()
    const title = screen.getByRole('textbox', { name: /^Title/ })
    fireEvent.change(title, { target: { value: 'Half written' } })
    toggle()
    await portalShown()
    expect(screen.getByTestId('preview-unsaved')).toHaveTextContent(NOTICE)

    exit()
    expect(screen.getByRole('textbox', { name: /^Title/ })).toHaveValue('Half written')
  })

  it('drops the typed draft and any staged preview when the exercise changes (XC-001)', async () => {
    const scope = {
      exerciseId: 'ex-a', exerciseName: 'A', timeZone: 'UTC', status: 'live' as const,
    }
    vi.mocked(resolveExerciseContext)
      .mockResolvedValueOnce(scope)
      .mockResolvedValue({ ...scope, exerciseId: 'ex-b', exerciseName: 'B' })
    renderRunSheet(<SessionProvider><Switcher /><PortalSetupRoute /></SessionProvider>)
    const city = await screen.findByRole('textbox', { name: /^City/ })
    fireEvent.change(city, { target: { value: 'Exercise A draft' } })
    toggle()

    fireEvent.click(screen.getByRole('button', { name: 'Switch exercise' }))
    await waitFor(() => expect(screen.queryByTestId('preview-as-participant'))
      .not.toBeInTheDocument())
    expect(await screen.findByRole('textbox', { name: /^City/ }))
      .not.toHaveValue('Exercise A draft')
  })

  it('reads the portal again on every opening, never from a kept cache', async () => {
    const get = vi.spyOn(api, 'get')
    const reads = () => get.mock.calls.filter(([url]) => url === '/portal').length
    await open()
    toggle()
    await portalShown()
    expect(reads()).toBe(1)
    exit()
    toggle()
    await portalShown()
    expect(reads()).toBe(2)
  })
})

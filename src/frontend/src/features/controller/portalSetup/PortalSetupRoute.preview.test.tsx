/**
 * features/controller/portalSetup/PortalSetupRoute.preview.test.tsx
 * ---------------------------------------------------------------------------
 * "Preview as participant" from Portal setup (exercise-portal story 24): it opens
 * on the Portal, the page stays MOUNTED behind it (typed input and scroll come
 * back), the strip says saved settings are shown, and the portal is read again on
 * every opening. The real staff frame is used, so a remount of the work area
 * would fail here; only the header and toolstrip are stand-ins.
 */
import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionProvider } from '@/core/auth'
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

/**
 * features/staffShell/components/PreviewChannelLoad.test.tsx
 * ---------------------------------------------------------------------------
 * Exercise-portal story 24 (AC7): a channel file that is gone (a deploy removed it)
 * must not reload the staff page over unsaved input. The portal's chunk fails here.
 */
import { fireEvent, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionProvider } from '@/core/auth'
import { preloadWhenIdle } from '@/core/lazy/preloadWhenIdle'
import { renderRunSheet } from '@/features/controller/runSheet/runSheetTestHarness'
import { PortalSetupRoute } from '@/features/controller/portalSetup/PortalSetupRoute'
import { resetPortalSetupMock } from '@/features/controller/portalSetup/portalSetupMock'

vi.mock('@/features/portal/PortalChannel', () => {
  throw new Error('Failed to fetch dynamically imported module')
})
vi.mock('@/core/lazy/preloadWhenIdle', () => ({ preloadWhenIdle: vi.fn(() => () => {}) }))
vi.mock('@/features/staffShell/components/StaffHeader', () => ({
  StaffHeader: ({ onTogglePreview }: { onTogglePreview?: () => void }) => (
    <button type="button" onClick={onTogglePreview}>Preview as participant</button>
  ),
}))
vi.mock('@/features/staffShell/components/Toolstrip', () => ({ Toolstrip: () => null }))

beforeEach(() => {
  resetPortalSetupMock()
  sessionStorage.clear()
})

describe('Preview channel code that does not load', () => {
  it('shows the retry state, does not reload the page, and keeps typed input', async () => {
    renderRunSheet(<SessionProvider><PortalSetupRoute /></SessionProvider>)
    const city = await screen.findByRole('textbox', { name: /^City/ })
    fireEvent.change(city, { target: { value: 'Typed, not saved' } })
    fireEvent.click(screen.getByRole('button', { name: 'Preview as participant' }))

    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(navigator.onLine).toBe(true)
    // An automatic reload records itself here first; a reload would also leave "loading" up.
    expect(sessionStorage.getItem('pulse.chunkReloadedAt')).toBeNull()

    fireEvent.click(screen.getByTestId('preview-exit'))
    expect(city).toHaveValue('Typed, not saved')
  })

  it('fetches the four channels ahead while a preview-capable surface is open', async () => {
    vi.mocked(preloadWhenIdle).mockClear()
    renderRunSheet(<SessionProvider><PortalSetupRoute /></SessionProvider>)
    await screen.findByRole('textbox', { name: /^City/ })

    expect(vi.mocked(preloadWhenIdle).mock.calls.at(-1)?.[0]).toHaveLength(4)
  })
})

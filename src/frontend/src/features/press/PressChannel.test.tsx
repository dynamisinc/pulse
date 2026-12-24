/**
 * Story 07 mount: `/press/compose[/:releaseId]` through the real channel element, on the press
 * mock. A non-PIO sees an in-fiction read-only state and never the composer; the URL follows the
 * draft without restarting the editor; an unknown path is the participant not-found.
 */
import { describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { api } from '@/core/services/api'
import { MOCK_RETURNED_RELEASE_AUTHOR, setPressMockScenario } from './mocks'
import { PressChannel } from './PressChannel'
import { matchPressRoute } from './routeTable'
import { installComposerHarness, renderWithProviders } from './composer/sheet/testing/composerTestUtils'

// The write gate (`useCanWrite`) reads the session.
vi.mock('@/core/auth/session', async importOriginal => ({
  ...await importOriginal<typeof import('@/core/auth/session')>(),
  useSession: () => ({ isReadOnly: false }),
}))
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

installComposerHarness()

function Where() {
  const navigate = useNavigate()
  return (
    <>
      <p data-testid="where">{useLocation().pathname}</p>
      <button type="button" onClick={() => void navigate('/social')}>leave</button>
    </>
  )
}

function mountAt(path: string) {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/press/*" element={<PressChannel options={{ compose: { debounceMs: 60 } }} />} />
        <Route path="/social" element={<p>social</p>} />
      </Routes>
      <Where />
    </>,
    path,
  )
}

describe('the press route table (story 09 extends it)', () => {
  it('matches the read and composer routes; compose is never a newsroom', () => {
    expect(matchPressRoute('/press/compose')).toEqual({ kind: 'compose', releaseId: null })
    expect(matchPressRoute('/press/compose/abc-1')).toEqual({ kind: 'compose', releaseId: 'abc-1' })
    expect(matchPressRoute('/press')).toEqual({ kind: 'wire' })
    expect(matchPressRoute('/press/kestrel')).toEqual({ kind: 'newsroom', outletSlug: 'kestrel' })
    expect(matchPressRoute('/press/kestrel/a-b'))
      .toEqual({ kind: 'release', outletSlug: 'kestrel', contentSlug: 'a-b' })
    expect(matchPressRoute('/press/compose/a/b')).toEqual({ kind: 'unknown' })
  })
})

describe('PressChannel', () => {
  it('shows the sheet for a press officer', async () => {
    mountAt('/press/compose')
    expect(await screen.findByTestId('release-sheet')).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Headline' })).toBeTruthy()
  })

  it('shows an in-fiction read-only state, never the composer, for a person with no orgs', async () => {
    setPressMockScenario('noOrgs')
    mountAt('/press/compose')
    const state = await screen.findByTestId('composer-state-readOnly')
    expect(state.textContent).toMatch(/press officers/)
    expect(screen.queryByTestId('release-sheet')).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Headline' })).toBeNull()
  })

  it('a 403 from the orgs route is the same read-only state', async () => {
    const { axiosError } = await import('@/features/channels/data/dataTestUtils')
    // By URL: the desk strip reads the approval inbox before the composer reads its orgs.
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation((url, config) => (
      url === '/press/orgs' ? Promise.reject(axiosError(403)) : real(url, config)
    ))
    mountAt('/press/compose')
    expect(await screen.findByTestId('composer-state-readOnly')).toBeTruthy()
  })

  it('opens an existing returned release at its address', async () => {
    mountAt(`/press/compose/${MOCK_RETURNED_RELEASE_AUTHOR.id}`)
    const headline = await screen.findByRole('textbox', { name: 'Headline' })
    expect((headline as HTMLTextAreaElement).value).toBe(MOCK_RETURNED_RELEASE_AUTHOR.headline)
  })

  it('an unknown release id is not found', async () => {
    mountAt('/press/compose/does-not-exist')
    expect(await screen.findByTestId('composer-state-notFound')).toBeTruthy()
  })

  it('the first save moves the address to the draft and the editor keeps its text and focus', async () => {
    mountAt('/press/compose')
    const headline = await screen.findByRole('textbox', { name: 'Headline' })
    await userEvent.type(headline, 'Shelters open')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toMatch(/^\/press\/compose\/.+/))
    // The same textarea element: the composer did not remount.
    expect(screen.getByRole('textbox', { name: 'Headline' })).toBe(headline)
    expect((headline as HTMLTextAreaElement).value).toBe('Shelters open')
    await userEvent.type(headline, '!')
    await waitFor(() => expect(screen.getByTestId('autosave-status').textContent).toMatch(/Saved at/))
    expect((headline as HTMLTextAreaElement).value).toBe('Shelters open!')
  })

  it('keeps focus in the headline across the first save (the REAL focus hook, gate-1 CR-001)', async () => {
    mountAt('/press/compose')
    const headline = await screen.findByRole('textbox', { name: 'Headline' })
    await userEvent.type(headline, 'S')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toMatch(/^\/press\/compose\/.+/))
    // The address moved; focus did not jump to the letterhead heading.
    expect(document.activeElement).toBe(headline)
    await userEvent.keyboard('helters open')
    expect((headline as HTMLTextAreaElement).value).toBe('Shelters open')
    expect(document.activeElement).toBe(headline)
  })

  it('leaving mid-save saves the draft but never pulls the PIO back (gate-1 CR-002)', async () => {
    const post = vi.spyOn(api, 'post')
    mountAt('/press/compose')
    await userEvent.type(await screen.findByRole('textbox', { name: 'Headline' }), 'Leaving')
    await userEvent.click(screen.getByRole('button', { name: 'leave' }))
    expect(screen.getByTestId('where').textContent).toBe('/social')
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(screen.getByTestId('where').textContent).toBe('/social')
  })

  it('an unknown press path is the participant not-found', async () => {
    mountAt('/press/nowhere')
    expect(
      await screen.findByText(/not found|couldn.t find|isn.t here|doesn.t exist/i),
    ).toBeTruthy()
  })
})

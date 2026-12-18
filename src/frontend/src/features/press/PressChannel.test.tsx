/**
 * Story 07 mount: `/press/compose[/:releaseId]` through the real channel element, on the press
 * mock. A non-PIO sees an in-fiction read-only state and never the composer; the URL follows the
 * draft without restarting the editor; an unknown path is the participant not-found.
 */
import { describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation } from 'react-router-dom'
import { api } from '@/core/services/api'
import { MOCK_RETURNED_RELEASE_AUTHOR, setPressMockScenario } from './mocks'
import { PressChannel } from './PressChannel'
import { matchPressRoute } from './routeTable'
import { installComposerHarness, renderWithProviders } from './composer/sheet/testing/composerTestUtils'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))
vi.mock('@/features/participant-shell/channelRouter/useChannelSwitchFocus', () => ({
  useChannelSwitchFocus: () => {},
}))

installComposerHarness()

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>
}

function mountAt(path: string) {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/press/*" element={<PressChannel options={{ compose: { debounceMs: 15 } }} />} />
      </Routes>
      <Where />
    </>,
    path,
  )
}

describe('the press route table (story 09 extends it)', () => {
  it('matches only the two composer routes', () => {
    expect(matchPressRoute('/press/compose')).toEqual({ kind: 'compose', releaseId: null })
    expect(matchPressRoute('/press/compose/abc-1')).toEqual({ kind: 'compose', releaseId: 'abc-1' })
    expect(matchPressRoute('/press')).toEqual({ kind: 'unknown' })
    expect(matchPressRoute('/press/wire')).toEqual({ kind: 'unknown' })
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
    vi.spyOn(api, 'get').mockRejectedValueOnce(axiosError(403))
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

  it('an unknown press path is the participant not-found', async () => {
    mountAt('/press/nowhere')
    expect(await screen.findByText(/not found|couldn.t find|isn.t here|doesn.t exist/i)).toBeTruthy()
  })
})

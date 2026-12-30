/**
 * A new release in an exercise with no Wire Room (local e2e F1): every newsroom hangs under The
 * Wire Room, so without it the release cannot be filed and no newsroom can be created. The shell's
 * "add the standard outlet" notice, which the release (`ownsOutlet`) used to suppress, now offers a
 * controller one click to add it, and tells anyone else to ask a controller.
 */
import './registerReleaseEditor'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { WIRE_ROOM_SLUG } from '@/features/press/contract'
import { renderRunSheet } from '@/features/controller/runSheet/runSheetTestHarness'
import { ContentEditorView } from '../../ContentEditorView'
import { contentMock, resetContentMock } from '../../contentMock'
import { renderEditorView } from '../../contentTestKit'
import type { StaffOutletDto } from '../../types'
import { installProseMirrorPolyfills } from '../../article/articleTestSetup'
import { setKnownOutlets } from './releaseOutlets'

installProseMirrorPolyfills()

// Independent of the demo switch (#936): these tests need the Press channel offered.
vi.mock('@/core/config/offeredFeatures', async () =>
  (await import('@/test/offeredFeatures')).offeredFeaturesMock())

const access = vi.hoisted(() => ({ canControl: true }))
vi.mock('@/features/controller/access/useCanControl', () => ({
  useCanControl: () => access.canControl,
  useCanEditContent: () => access.canControl,
  useCanStaffPost: () => access.canControl,
  useCanStaffPin: () => access.canControl,
}))

/** The mock outlets with no press outlet at all: a blank exercise that turned Press on. */
async function withoutPress(): Promise<{ rest: StaffOutletDto[], wire: StaffOutletDto }> {
  const all = await contentMock.outlets()
  const wire = all.find(outlet => outlet.channelId === 'press'
    && outlet.slug === WIRE_ROOM_SLUG && outlet.parentOutletId === null)
  if (wire === undefined) throw new Error('the mock needs a Wire Room')
  const rest = all.filter(outlet => outlet.channelId !== 'press')
  vi.spyOn(contentMock, 'outlets').mockResolvedValue(rest)
  return { rest, wire }
}

beforeEach(() => {
  access.canControl = true
  resetContentMock()
  setKnownOutlets(null)
})
afterEach(() => vi.restoreAllMocks())

describe('a release with no Wire Room', () => {
  it('offers a controller one click to add The Wire Room, and never files the release under it', async () => {
    const { rest, wire } = await withoutPress()
    const add = vi.spyOn(contentMock, 'addDefaultOutlets').mockResolvedValue([wire])
    // The outlets prop changes after the add, as the reloaded list would: had the shell taken the
    // added outlet as the draft's, the Wire Room's name would now resolve in the outlet text.
    let setOutlets: (next: StaffOutletDto[]) => void = () => undefined
    function Host() {
      const [outlets, set] = useState(rest)
      setOutlets = set
      return (
        <ContentEditorView
          kind="release"
          initialItem={null}
          outlets={outlets}
          canControl
          onBack={() => undefined}
          onNotice={() => undefined}
        />
      )
    }
    renderRunSheet(<Host />)
    await screen.findByTestId('content-editor-view')

    expect(screen.getByTestId('no-outlet-notice')).toHaveTextContent('The Wire Room is missing.')
    fireEvent.click(screen.getByRole('button', { name: 'Add The Wire Room' }))
    await waitFor(() => expect(add).toHaveBeenCalledWith('press'))
    act(() => setOutlets([...rest, wire]))

    await waitFor(() => expect(screen.queryByTestId('no-outlet-notice')).toBeNull())
    expect(screen.getByTestId('shell-outlet-text')).toHaveTextContent(/^Outlet$/)
  })

  it('tells a non-controller to ask a controller, with no add button', async () => {
    access.canControl = false
    const { rest } = await withoutPress()
    await renderEditorView({ item: null, kind: 'release', outlets: rest, canControl: false })

    expect(screen.getByTestId('no-outlet-notice'))
      .toHaveTextContent('Ask a controller to add it here before you publish to this channel.')
    expect(screen.queryByTestId('add-default-outlet')).toBeNull()
  })

  it('is absent once The Wire Room exists, newsrooms or not', async () => {
    const all = await contentMock.outlets()
    const view = await renderEditorView({ item: null, kind: 'release', outlets: all })
    expect(screen.queryByTestId('no-outlet-notice')).toBeNull()
    view.unmount()

    // The Wire Room alone (no newsroom yet): the editor's own "Create a newsroom" takes over.
    const wireOnly = all.filter(outlet => outlet.channelId !== 'press'
      || (outlet.slug === WIRE_ROOM_SLUG && outlet.parentOutletId === null))
    await renderEditorView({ item: null, kind: 'release', outlets: wireOnly })
    expect(screen.queryByTestId('no-outlet-notice')).toBeNull()
  })
})

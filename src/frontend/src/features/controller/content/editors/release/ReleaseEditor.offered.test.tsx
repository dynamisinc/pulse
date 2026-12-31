/**
 * The release editor under the demo switch (#936, `core/config/offeredFeatures.ts`): with Press
 * hidden (today's default) Channel content offers no "New press release", even with the release
 * editor registered; with Press offered it does. Press-room story 13.
 */
import './registerReleaseEditor'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import { renderRunSheet } from '../../../runSheet/runSheetTestHarness'
import { ContentAuthoringShell } from '../../ContentAuthoringShell'
import { resetContentMock } from '../../contentMock'
import { hideChannels, resetOfferedFeatures } from '@/test/offeredFeatures'

vi.mock('@/core/config/offeredFeatures', async () =>
  (await import('@/test/offeredFeatures')).offeredFeaturesMock())

vi.mock('@/features/controller/access/useCanControl', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCanControl: () => true,
  useCanWriteChannelContent: () => true,
  useCanEditContent: () => true,
  useCanStaffPost: () => true,
  useCanStaffPin: () => true,
}))

beforeEach(() => {
  resetContentMock()
  resetOfferedFeatures()
})

describe('release editor and the Press switch', () => {
  it('offers no New press release while Press is hidden', async () => {
    hideChannels('press')
    renderRunSheet(<ContentAuthoringShell />)
    await screen.findAllByTestId('content-row')
    expect(within(screen.getByTestId('new-group')).queryByTestId('new-kind-release')).toBeNull()
  })

  it('offers New press release while Press is offered', async () => {
    renderRunSheet(<ContentAuthoringShell />)
    await screen.findAllByTestId('content-row')
    expect(within(screen.getByTestId('new-group')).getByTestId('new-kind-release')).toBeTruthy()
  })
})

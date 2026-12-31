/**
 * features/controller/content/NoOutletNotice.test.tsx
 * The way out of "channel on, no outlet": a controller adds the standard one and the draft uses it.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { resetContentMock, contentMock } from './contentMock'
import { TestEditor, renderEditorView } from './contentTestKit'
import { registerContentKindEditor, resetContentKindEditorsForTests } from './kindEditors'
import { ContentApiError, type StaffOutletDto } from './types'

const outlet = {
  ...(await contentMock.outlets())[0], id: 'wx-1', channelId: 'weather' as const, name: 'The Weather Desk',
} as StaffOutletDto

beforeEach(() => {
  resetContentMock()
  resetContentKindEditorsForTests()
  registerContentKindEditor('weather_product', TestEditor)
})
afterEach(() => {
  vi.restoreAllMocks()
  resetContentKindEditorsForTests()
})

it('adds the standard outlet for the channel', async () => {
  const add = vi.spyOn(contentMock, 'addDefaultOutlets').mockResolvedValue([outlet])
  await renderEditorView({ item: null, kind: 'weather_product', outlets: [] })
  fireEvent.click(screen.getByRole('button', { name: 'Add the standard weather outlet' }))
  await waitFor(() => expect(add).toHaveBeenCalledWith('weather'))
})

it('says why when the server refuses', async () => {
  vi.spyOn(contentMock, 'addDefaultOutlets')
    .mockRejectedValue(new ContentApiError('forbidden', 403, ['Controllers only.']))
  await renderEditorView({ item: null, kind: 'weather_product', outlets: [] })
  fireEvent.click(screen.getByTestId('add-default-outlet'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Controllers only.')
})

it('tells a reader that a controller can add one, and is absent when an outlet exists', async () => {
  const view = await renderEditorView({
    item: null, kind: 'weather_product', outlets: [], canControl: false,
  })
  expect(screen.getByTestId('no-outlet-notice')).toHaveTextContent(/A controller can add one/)
  expect(screen.queryByTestId('add-default-outlet')).toBeNull()
  view.unmount()
  await renderEditorView({ item: null, kind: 'weather_product', outlets: [outlet] })
  expect(screen.queryByTestId('no-outlet-notice')).toBeNull()
})

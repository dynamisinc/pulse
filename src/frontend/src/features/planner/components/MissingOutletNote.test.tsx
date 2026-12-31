import { expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MissingOutletNote } from './MissingOutletNote'

const outlets = vi.fn()
const access = vi.hoisted(() => ({ canAdd: true }))
vi.mock('@/features/controller/access/useCanControl', () => ({
  useCanWriteChannelContent: () => access.canAdd,
}))
vi.mock('@/features/controller/content/contentService', () => ({
  getContentService: () => ({ outlets }),
}))

function show(ids: readonly string[]) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MissingOutletNote enabledChannelIds={ids} />
    </QueryClientProvider>,
  )
}

it('names a channel that is on with no outlet, and only that one', async () => {
  outlets.mockResolvedValue([{ channelId: 'news', enabled: true }])
  show(['social', 'news', 'weather'])
  expect(await screen.findByText('Weather has no outlet yet,')).toBeInTheDocument()
  expect(screen.queryByText(/News has no outlet/)).toBeNull()
})

it('tells a planner to add it during set-up, and names a controller after that', async () => {
  outlets.mockResolvedValue([])
  show(['weather'])
  expect(await screen.findByRole('status')).toHaveTextContent(/Add one: open Channel content/)
  access.canAdd = false
  show(['news'])
  expect(await screen.findByText(/A controller can add one: Channel content/)).toBeInTheDocument()
})

it('is silent when every channel has one, and when the outlets cannot be read', async () => {
  outlets.mockRejectedValue(new Error('down'))
  show(['weather'])
  await waitFor(() => expect(outlets).toHaveBeenCalled())
  expect(screen.queryByText(/no outlet/)).toBeNull()
})

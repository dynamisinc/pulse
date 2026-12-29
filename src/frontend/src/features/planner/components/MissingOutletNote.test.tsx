import { expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MissingOutletNote } from './MissingOutletNote'

const outlets = vi.fn()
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

it('is silent when every channel has one, and when the outlets cannot be read', async () => {
  outlets.mockRejectedValue(new Error('down'))
  show(['weather'])
  await waitFor(() => expect(outlets).toHaveBeenCalled())
  expect(screen.queryByText(/no outlet/)).toBeNull()
})

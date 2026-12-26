/**
 * features/controller/topStoriesBoard/TopStoriesBoardRoute.preview.test.tsx
 * ---------------------------------------------------------------------------
 * "Preview as participant" from the Top Stories board (exercise-portal story 24,
 * PRT-004): it opens on the Portal with the board kept mounted, and the portal's
 * Top Stories module shows the news list in the SERVER's order, read again on
 * each opening, with the first story as the Lead. The server order itself is the
 * board's order (story 22); here the test answers the list read.
 */
import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, beforeAll } from 'vitest'
import { SessionProvider } from '@/core/auth'
import { api } from '@/core/services/api'
// Channels are registered by `App.tsx`; the portal shows a module only for a registered one.
import '@/features/news'
import { MOCK_INCIDENT_LEAD } from '@/features/portal/mocks'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { TopStoriesBoardRoute } from './TopStoriesBoardRoute'

vi.mock('@/features/staffShell/components/StaffHeader', () => ({
  StaffHeader: ({ onTogglePreview }: { onTogglePreview?: () => void }) => (
    <button type="button" onClick={onTogglePreview}>Preview as participant</button>
  ),
}))
vi.mock('@/features/staffShell/components/Toolstrip', () => ({ Toolstrip: () => null }))

const story = (n: number) => ({
  ...MOCK_INCIDENT_LEAD,
  id: `5a0c2e41-7b8d-4c9e-a0f1-2b3c4d5e70${n}0`,
  slug: `story-${n}`,
  permalink: `${MOCK_INCIDENT_LEAD.permalink}-${n}`,
  headline: `Story number ${n}`,
})

let order = [1, 2, 3]
const realGet = api.get.bind(api)

beforeEach(() => {
  order = [1, 2, 3]
  vi.spyOn(api, 'get').mockImplementation(((url: string, config?: unknown) => {
    // News and Portal are on for this exercise (the canned mock has Social only).
    if (url === '/channel-nav-config') {
      return Promise.resolve({
        data: {
          channels: ['social', 'portal', 'news'].map(id => (
            { id, label: id, icon: id, enabled: true })),
          currentChannelId: 'social',
          hideWhenSingleChannel: false,
        },
        status: 200,
      })
    }
    const params = (config as { params?: { featured?: boolean } } | undefined)?.params
    if (url === '/channels/news/content' && params?.featured) {
      return Promise.resolve({ data: { items: order.map(story), nextCursor: null }, status: 200 })
    }
    return realGet(url, config as never)
  }) as typeof api.get)
})
afterEach(() => vi.restoreAllMocks())

const toggle = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Preview as participant' }))

async function previewedHeadlines() {
  const frame = await screen.findByTestId('preview-frame', {}, { timeout: 5000 })
  const lead = await within(frame).findByTestId('top-stories-lead', {}, { timeout: 5000 })
  expect(lead).toHaveTextContent(`Story number ${order[0]}`)
  const module = lead.closest<HTMLElement>('[data-portal-module]')
  expect(module).not.toBeNull()
  return within(module as HTMLElement)
    .getAllByRole('heading', { level: 3 })
    .map(node => node.textContent)
}

// The host loads the portal on demand. Fetch it once up front, so a busy full run does not
// spend a test's timeout transforming it.
beforeAll(async () => {
  await import('@/features/portal/PortalChannel')
}, 60_000)

describe('Top Stories board preview', () => {
  it('shows the module in the current order, Lead first, and the board survives', async () => {
    renderRunSheet(<SessionProvider><TopStoriesBoardRoute /></SessionProvider>)
    const board = await screen.findByTestId('top-stories-board')

    toggle()
    expect(screen.getByRole('radio', { name: 'Portal' })).toBeChecked()
    expect(await previewedHeadlines())
      .toEqual(['Story number 1', 'Story number 2', 'Story number 3'])

    fireEvent.click(screen.getByTestId('preview-exit'))
    expect(screen.getByTestId('top-stories-board')).toBe(board)

    order = [3, 1, 2]
    toggle()
    expect(await previewedHeadlines())
      .toEqual(['Story number 3', 'Story number 1', 'Story number 2'])
  })
})

/**
 * The Top Stories board against the in-memory staff server (exercise-portal story 22, #785).
 */
import { screen, waitFor, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import axe from 'axe-core'
import { FakeConnection, manualFrames } from '@/features/channels/data/dataTestUtils'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { contentMock, contentMockControls, resetContentMock } from '../content/contentMock'
import { ContentApiError } from '../content/types'
import { clearPublishedNews, publishStory } from './boardTestKit'
import { reorderFeatured } from './reorderService'
import { TopStoriesBoard } from './TopStoriesBoard'

const role = vi.hoisted(() => ({ canControl: true }))
vi.mock('../access', () => ({ useCanControl: () => role.canControl }))
vi.mock('./reorderService', async importOriginal => {
  const actual = await importOriginal<typeof import('./reorderService')>()
  return { reorderFeatured: vi.fn(actual.reorderFeatured) }
})

let connection: FakeConnection
let frames: ReturnType<typeof manualFrames>
let alpha: string
let bravo: string
let charlie: string

beforeEach(async () => {
  role.canControl = true
  resetContentMock()
  vi.mocked(reorderFeatured).mockClear()
  await clearPublishedNews()
  alpha = await publishStory('Alpha story', { rank: 1 })
  bravo = await publishStory('Bravo story', { rank: 2, background: true })
  charlie = await publishStory('Charlie story')
  connection = new FakeConnection()
  frames = manualFrames()
})

async function mount() {
  const view = renderRunSheet(
    <TopStoriesBoard stream={{ connection, scheduleFrame: frames.scheduleFrame }} />,
  )
  await screen.findByRole('list', { name: 'Pinned stories' })
  await waitFor(() => expect(headlines('Pinned stories').length).toBeGreaterThan(0))
  return view
}

function headlines(list: string): string[] {
  return within(screen.getByRole('list', { name: list }))
    .queryAllByTestId('board-headline')
    .map(node => node.textContent ?? '')
}

const stored = (id: string) => contentMockControls.snapshot().find(item => item.id === id)
const ranks = () => [alpha, bravo, charlie].map(id => stored(id)?.featuredRank)
const notice = () => screen.getByTestId('board-notice')

describe('order', () => {
  it('lists pinned in rank order, a labelled divider, then the most recent, with one Lead', async () => {
    await mount()
    expect(headlines('Pinned stories')).toEqual(['Alpha story', 'Bravo story'])
    expect(headlines('Automatic stories')).toEqual(['Charlie story'])

    const divider = screen.getByTestId('board-divider')
    expect(divider).toHaveTextContent('Automatic: most recent stories')
    const pinned = screen.getByRole('list', { name: 'Pinned stories' })
    const automatic = screen.getByRole('list', { name: 'Automatic stories' })
    expect(pinned.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(divider.compareDocumentPosition(automatic) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy()

    const leads = screen.getAllByTestId('board-lead')
    expect(leads).toHaveLength(1)
    expect(leads[0]).toHaveTextContent('Lead')
    expect(leads[0]?.closest('li')).toHaveTextContent('Alpha story')
  })

  it('shows rank and background to staff, and status as text with an icon', async () => {
    await mount()
    const row = screen.getAllByTestId('pinned-row')[1] as HTMLElement
    expect(within(row).getByTestId('board-rank')).toHaveTextContent('Rank 2')
    expect(within(row).getByTestId('board-background')).toHaveTextContent('Background')
    expect(within(row).getByTestId('content-status-text')).toHaveTextContent('Published')
    expect(within(row).getByTestId('content-status-icon')).toBeInTheDocument()
    expect(within(row).queryByRole('checkbox')).not.toBeInTheDocument()
  })
})

describe('pin and unpin', () => {
  it('pins at the next rank, announces it and focuses the new row', async () => {
    const user = userEvent.setup()
    await mount()
    await user.click(screen.getByRole('button', { name: 'Pin: Charlie story' }))
    await waitFor(() => expect(headlines('Pinned stories')).toContain('Charlie story'))
    expect(ranks()).toEqual([1, 2, 3])
    expect(notice()).toHaveTextContent('Pinned "Charlie story" at rank 3.')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Unpin: Charlie story' })).toHaveFocus())
  })

  it('unpins back to the automatic list', async () => {
    const user = userEvent.setup()
    await mount()
    await user.click(screen.getByRole('button', { name: 'Unpin: Alpha story' }))
    await waitFor(() => expect(headlines('Pinned stories')).toEqual(['Bravo story']))
    expect(stored(alpha)?.featuredRank).toBeNull()
    expect(headlines('Automatic stories')).toContain('Alpha story')
    expect(screen.getByTestId('board-lead').closest('li')).toHaveTextContent('Bravo story')
    await waitFor(() => expect(screen.getByTestId(`pin-${alpha}`)).toHaveFocus())
  })
})

describe('reorder', () => {
  it('moves down and up from the keyboard and persists through feature/reorder', async () => {
    const user = userEvent.setup()
    await mount()

    screen.getByRole('button', { name: 'Move down: Alpha story' }).focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(headlines('Pinned stories')).toEqual(['Bravo story', 'Alpha story']))
    expect(reorderFeatured).toHaveBeenLastCalledWith([bravo, alpha])
    expect(ranks().slice(0, 2)).toEqual([2, 1])
    expect(notice()).toHaveTextContent('Moved "Alpha story" down to position 2 of 2.')
    // At the bottom now, so Move down is disabled and focus lands on Move up.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Move up: Alpha story' })).toHaveFocus())

    await user.keyboard(' ')
    await waitFor(() => expect(headlines('Pinned stories')).toEqual(['Alpha story', 'Bravo story']))
    expect(ranks().slice(0, 2)).toEqual([1, 2])
  })

  it('disables Move up on the first row and Move down on the last', async () => {
    await mount()
    expect(screen.getByRole('button', { name: 'Move up: Alpha story' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Move down: Bravo story' })).toBeDisabled()
  })

  it('on a 409 applies nothing, refetches and says so', async () => {
    const user = userEvent.setup()
    await mount()
    const list = vi.spyOn(contentMock, 'list')
    vi.mocked(reorderFeatured).mockImplementationOnce(async () => {
      list.mockClear()
      throw new ContentApiError('conflict', 409, ['Cannot feature an item that is retracted.'])
    })
    await user.click(screen.getByRole('button', { name: 'Move down: Alpha story' }))
    await waitFor(() => expect(notice()).toHaveTextContent('Nothing was changed.'))
    expect(notice().querySelector('[data-tone="warn"] svg')).not.toBeNull()
    expect(headlines('Pinned stories')).toEqual(['Alpha story', 'Bravo story'])
    expect(ranks().slice(0, 2)).toEqual([1, 2])
    expect(list).toHaveBeenCalled()
    list.mockRestore()
  })

  it('sends nothing when another controller changed the order since it was shown', async () => {
    const user = userEvent.setup()
    await mount()
    await contentMock.feature(charlie, 3)
    await user.click(screen.getByRole('button', { name: 'Move down: Alpha story' }))
    await waitFor(() => expect(notice()).toHaveTextContent('Nothing was changed.'))
    expect(reorderFeatured).not.toHaveBeenCalled()
    expect(ranks()).toEqual([1, 2, 3])
    expect(headlines('Pinned stories')).toEqual(['Alpha story', 'Bravo story', 'Charlie story'])
  })

  it('the mock server refuses a list with a retracted item and applies nothing', async () => {
    await contentMock.retract(bravo)
    await expect(reorderFeatured([bravo, alpha])).rejects.toMatchObject({ status: 409 })
    expect(stored(alpha)?.featuredRank).toBe(1)
  })
})

describe('retracted items', () => {
  it('cannot be pinned: a story retracted under the board is refused', async () => {
    const user = userEvent.setup()
    await mount()
    await contentMock.retract(charlie)
    const feature = vi.spyOn(contentMock, 'feature')
    await user.click(screen.getByRole('button', { name: 'Pin: Charlie story' }))
    await waitFor(() => expect(notice()).toHaveTextContent('Nothing was changed.'))
    expect(feature).not.toHaveBeenCalled()
    expect(stored(charlie)?.featuredRank).toBeNull()
    expect(screen.queryByText('Charlie story')).not.toBeInTheDocument()
    feature.mockRestore()
  })

  it('are never listed, even when they still hold a rank', async () => {
    await contentMock.retract(alpha)
    await mount()
    expect(headlines('Pinned stories')).toEqual(['Bravo story'])
    expect(screen.queryByText('Alpha story')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pin: Alpha story' })).not.toBeInTheDocument()
  })

  it('falls off the open board when the retraction arrives on the live stream', async () => {
    await mount()
    const permalink = stored(alpha)?.permalink
    await contentMock.retract(alpha)
    act(() => {
      connection.emit('ContentRetracted', {
        id: alpha,
        channelId: 'news',
        permalink,
        retractedScenarioTime: '2026-12-02T15:00:00Z',
      })
      frames.tick()
    })
    // Well inside the 4 s poll, so the stream did it.
    await waitFor(
      () => expect(screen.queryByText('Alpha story')).not.toBeInTheDocument(),
      { timeout: 1000 },
    )
    expect(headlines('Pinned stories')).toEqual(['Bravo story'])
    expect(screen.getByTestId('board-lead').closest('li')).toHaveTextContent('Bravo story')
  })
})

describe('roles and accessibility', () => {
  it('shows a non-controller the order with no controls', async () => {
    role.canControl = false
    await mount()
    expect(screen.getByTestId('view-only-note')).toHaveTextContent('View only')
    expect(headlines('Pinned stories')).toEqual(['Alpha story', 'Bravo story'])
    expect(screen.queryByRole('button', { name: /Pin|Move|Unpin/ })).not.toBeInTheDocument()
    expect(screen.queryByTestId('board-add')).not.toBeInTheDocument()
  })

  it('has no axe violations', async () => {
    const { container } = await mount()
    const results = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })
    expect(results.violations).toEqual([])
  })
})

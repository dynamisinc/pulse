/**
 * The Top Stories board against the in-memory staff server (exercise-portal story 22, #785).
 */
import { screen, waitFor, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest'
import axe from 'axe-core'
import { FakeConnection, manualFrames } from '@/features/channels/data/dataTestUtils'
import { api } from '@/core/services/api'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { contentMock, contentMockControls, resetContentMock } from '../content/contentMock'
import { CONTENT_LIST_LIMIT } from '../content/contentService'
import { ContentApiError } from '../content/types'
import { clearPublishedNews, publishStory } from './boardTestKit'
import { reorderFeatured } from './reorderService'
import { TopStoriesBoard } from './TopStoriesBoard'
import { resetPortalSetupMock, setPortalSetupMockChannels } from '../portalSetup/portalSetupMock'
import {
  BOARD_FILTERS,
  BUSY_MESSAGE,
  TOO_MANY_PINS_MESSAGE,
  TRUNCATED_MESSAGE,
  UNREADABLE_MESSAGE,
  UNSHOWN_PIN_MESSAGE,
} from './useTopStoriesBoard'

const role = vi.hoisted(() => ({ canControl: true }))
vi.mock('../access', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCanWriteChannelContent: () => role.canControl,
}))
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
  resetPortalSetupMock()
  vi.mocked(reorderFeatured).mockClear()
  await clearPublishedNews()
  alpha = await publishStory('Alpha story', { rank: 1 })
  bravo = await publishStory('Bravo story', { rank: 2, background: true })
  charlie = await publishStory('Charlie story')
  connection = new FakeConnection()
  frames = manualFrames()
})

// A failed assertion must not leave a spy on the mock server for the next test.
afterEach(() => {
  vi.restoreAllMocks()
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

describe('limits', () => {
  it('refuses to reorder when the list is full, and says the board is cut off', async () => {
    const user = userEvent.setup()
    const rows = await contentMock.list(BOARD_FILTERS)
    const filler = rows.find(row => row.id === charlie)
    if (!filler) throw new Error('no filler row')
    const full = [
      ...rows,
      ...Array.from(
        { length: CONTENT_LIST_LIMIT - rows.length },
        (_, index) => ({ ...filler, id: `filler-${index}`, headline: `Filler ${index}` }),
      ),
    ]
    expect(full).toHaveLength(CONTENT_LIST_LIMIT)
    const list = vi.spyOn(contentMock, 'list').mockResolvedValue(full)
    await mount()
    expect(screen.getByTestId('board-truncated')).toBeVisible()
    expect(screen.getByTestId('board-truncated')).toHaveTextContent('most recently created')
    expect(screen.getByTestId('board-truncated'))
      .toHaveTextContent('The Lead and the order shown here may be wrong.')
    await user.click(screen.getByRole('button', { name: 'Move down: Alpha story' }))
    await waitFor(() => expect(notice()).toHaveTextContent(TRUNCATED_MESSAGE))
    expect(reorderFeatured).not.toHaveBeenCalled()
    list.mockRestore()
  }, 60_000)

  it('refuses to pin when the list is full', async () => {
    const user = userEvent.setup()
    const rows = await contentMock.list(BOARD_FILTERS)
    const filler = rows.find(row => row.id === charlie)
    if (!filler) throw new Error('no filler row')
    vi.spyOn(contentMock, 'list').mockResolvedValue([
      ...rows,
      ...Array.from(
        { length: CONTENT_LIST_LIMIT - rows.length },
        (_, index) => ({ ...filler, id: `filler-${index}`, headline: `Filler ${index}` }),
      ),
    ])
    const feature = vi.spyOn(contentMock, 'feature')
    await mount()
    await user.click(screen.getByTestId(`pin-${charlie}`))
    await waitFor(() => expect(notice()).toHaveTextContent(TRUNCATED_MESSAGE))
    expect(feature).not.toHaveBeenCalled()
  }, 60_000)

  it('refuses to reorder when a row could not be read', async () => {
    const user = userEvent.setup()
    const rows = await contentMock.list(BOARD_FILTERS)
    vi.spyOn(contentMock, 'list').mockResolvedValue([...rows, {} as (typeof rows)[number]])
    await mount()
    await user.click(screen.getByRole('button', { name: 'Move down: Alpha story' }))
    await waitFor(() => expect(notice()).toHaveTextContent(UNREADABLE_MESSAGE))
    expect(reorderFeatured).not.toHaveBeenCalled()
  })

  it('refuses to reorder when a featured row is not on the board', async () => {
    const user = userEvent.setup()
    const rows = await contentMock.list(BOARD_FILTERS)
    const filler = rows.find(row => row.id === charlie)
    if (!filler) throw new Error('no filler row')
    vi.spyOn(contentMock, 'list').mockResolvedValue(
      [...rows, { ...filler, id: 'undated', featuredRank: 3, publishedScenarioTime: null }],
    )
    await mount()
    await user.click(screen.getByRole('button', { name: 'Move down: Alpha story' }))
    await waitFor(() => expect(notice()).toHaveTextContent(UNSHOWN_PIN_MESSAGE))
    expect(reorderFeatured).not.toHaveBeenCalled()
  })

  it('names the limit when the server refuses more than 50 pinned stories', async () => {
    const user = userEvent.setup()
    for (let rank = 3; rank <= 51; rank += 1) await publishStory(`Pinned ${rank}`, { rank })
    await mount()
    await user.click(screen.getByTestId(`move-down-${alpha}`))
    await waitFor(() => expect(notice()).toHaveTextContent(TOO_MANY_PINS_MESSAGE))
    expect(reorderFeatured).toHaveBeenCalledTimes(1)
    expect(stored(alpha)?.featuredRank).toBe(1)
  }, 60_000)
})

describe('live frames', () => {
  const retractedFrame = (id: string) => ({
    id,
    channelId: 'news',
    permalink: stored(id)?.permalink,
    retractedScenarioTime: '2026-12-02T15:00:00Z',
  })
  const revisedFrame = (id: string) => ({
    id,
    channelId: 'news',
    permalink: stored(id)?.permalink,
    updatedScenarioTime: '2026-12-02T15:00:00Z',
    revisions: [],
    headline: stored(id)?.headline,
    dek: null,
  })
  const emit = (event: string, payload: unknown) => act(() => {
    connection.emit(event, payload)
    frames.tick()
  })

  it('drops a retracted row from the cache before any re-read answers', async () => {
    await mount()
    const stale = await contentMock.list(BOARD_FILTERS)
    let release: () => void = () => undefined
    const held = new Promise<typeof stale>(resolve => {
      release = () => resolve(stale)
    })
    // Every read from here (the frame's, or a poll's) still has the item and has not answered.
    const list = vi.spyOn(contentMock, 'list').mockImplementation(() => held)
    emit('ContentRetracted', retractedFrame(alpha))
    await waitFor(
      () => expect(screen.queryByText('Alpha story')).not.toBeInTheDocument(),
      { timeout: 1000 },
    )
    expect(headlines('Pinned stories')).toEqual(['Bravo story'])
    await act(async () => release())
    list.mockRestore()
  })

  it('is not undone by a read that was already in flight', async () => {
    await mount()
    const stale = await contentMock.list(BOARD_FILTERS)
    let release: () => void = () => undefined
    const held = new Promise<typeof stale>(resolve => {
      release = () => resolve(stale)
    })
    const real = contentMock.list
    const list = vi.spyOn(contentMock, 'list').mockImplementation(() => held)
    emit('ContentRevised', revisedFrame(bravo))
    await waitFor(() => expect(list).toHaveBeenCalled())
    list.mockImplementation(real)
    await contentMock.retract(alpha)
    emit('ContentRetracted', retractedFrame(alpha))
    await waitFor(() => expect(screen.queryByText('Alpha story')).not.toBeInTheDocument())
    // Let the released read reach the screen (React Query notifies on a timer) before looking.
    await act(async () => {
      release()
      await new Promise(resolve => setTimeout(resolve, 100))
    })
    expect(screen.queryByText('Alpha story')).not.toBeInTheDocument()
    list.mockRestore()
  })

  it('re-reads once at once and once more for a whole burst, leaving outlets alone', async () => {
    await mount()
    const list = vi.spyOn(contentMock, 'list')
    const outlets = vi.spyOn(contentMock, 'outlets')
    for (let index = 0; index < 20; index += 1) emit('ContentRevised', revisedFrame(bravo))
    await act(() => new Promise(resolve => setTimeout(resolve, 1600)))
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(list.mock.calls.length).toBeLessThanOrEqual(3)
    expect(outlets.mock.calls.length).toBeLessThanOrEqual(1)
    list.mockRestore()
    outlets.mockRestore()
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

describe('focus', () => {
  const heading = () => screen.getByTestId('board-portal-heading')

  it('goes to the list heading when the refused row has gone', async () => {
    const user = userEvent.setup()
    await mount()
    await contentMock.retract(charlie)
    await user.click(screen.getByRole('button', { name: 'Pin: Charlie story' }))
    await waitFor(() => expect(notice()).toHaveTextContent('Nothing was changed.'))
    await waitFor(() => expect(heading()).toHaveFocus())
  })

  it('stays where the user moved it while saving, and a second press is answered', async () => {
    const user = userEvent.setup()
    await mount()
    const real = contentMock.feature
    let release: () => void = () => undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const feature = vi.spyOn(contentMock, 'feature')
      .mockImplementationOnce(async (id, rank) => {
        await held
        return real(id, rank)
      })
    await user.click(screen.getByRole('button', { name: 'Pin: Charlie story' }))
    await waitFor(() => expect(feature).toHaveBeenCalled())

    const elsewhere = screen.getByRole('button', { name: 'Move down: Alpha story' })
    elsewhere.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(notice()).toHaveTextContent(BUSY_MESSAGE))
    expect(reorderFeatured).not.toHaveBeenCalled()

    await act(async () => release())
    await waitFor(() => expect(notice()).toHaveTextContent('Pinned "Charlie story"'))
    expect(notice()).not.toHaveTextContent(BUSY_MESSAGE)
    expect(elsewhere).toHaveFocus()
  })

  it('keeps the status line outside every busy region, so it is not held back', async () => {
    const user = userEvent.setup()
    await mount()
    vi.spyOn(contentMock, 'feature').mockImplementationOnce(() => new Promise(() => undefined))
    await user.click(screen.getByRole('button', { name: 'Pin: Charlie story' }))
    await waitFor(() =>
      expect(document.querySelector('[aria-busy="true"]')).not.toBeNull())
    expect(notice()).toHaveAttribute('role', 'status')
    expect(notice().closest('[aria-busy="true"]')).toBeNull()
  })

  it.each([
    ['is still on it', false],
    ['was lost to the body', true],
  ])('returns to the pressed control on a refusal when focus %s', async (_, lose) => {
    const user = userEvent.setup()
    const rows = await contentMock.list(BOARD_FILTERS)
    const filler = rows.find(row => row.id === charlie)
    if (!filler) throw new Error('no filler row')
    const full = [
      ...rows,
      ...Array.from(
        { length: CONTENT_LIST_LIMIT - rows.length },
        (_unused, index) => ({ ...filler, id: `filler-${index}`, headline: `Filler ${index}` }),
      ),
    ]
    const list = vi.spyOn(contentMock, 'list').mockResolvedValue(full)
    await mount()
    let release: () => void = () => undefined
    const held = new Promise<typeof full>(resolve => {
      release = () => resolve(full)
    })
    list.mockImplementation(() => held)
    const pressed = screen.getByRole('button', { name: 'Move down: Alpha story' })
    await user.click(pressed)
    expect(pressed).toHaveFocus()
    if (lose) {
      pressed.blur()
      expect(document.body).toHaveFocus()
    }
    await act(async () => release())
    await waitFor(() => expect(notice()).toHaveTextContent(TRUNCATED_MESSAGE))
    expect(pressed).toHaveFocus()
  }, 60_000)

  it('is not taken later when the result only shows on a later read', async () => {
    const user = userEvent.setup()
    await mount()
    const stale = await contentMock.list(BOARD_FILTERS)
    const real = contentMock.list
    // The pin's own check reads truly; every re-read after it is still the old board.
    const list = vi.spyOn(contentMock, 'list')
      .mockImplementationOnce(real)
      .mockResolvedValue(stale)
    await user.click(screen.getByRole('button', { name: 'Pin: Charlie story' }))
    await waitFor(() => expect(notice()).toHaveTextContent('Pinned "Charlie story"'))
    await waitFor(() => expect(heading()).toHaveFocus())

    const elsewhere = screen.getByRole('button', { name: 'Move down: Alpha story' })
    elsewhere.focus()
    list.mockRestore()
    act(() => {
      connection.emit('ContentRevised', {
        id: bravo,
        channelId: 'news',
        permalink: stored(bravo)?.permalink,
        updatedScenarioTime: '2026-12-02T15:00:00Z',
        revisions: [],
        headline: 'Bravo story',
        dek: null,
      })
      frames.tick()
    })
    await waitFor(() => expect(headlines('Pinned stories')).toContain('Charlie story'))
    expect(elsewhere).toHaveFocus()
  })
})

describe('failed reads', () => {
  it('shows only that the board could not load, with no empty-board claims', async () => {
    vi.spyOn(contentMock, 'list').mockRejectedValue(new Error('down'))
    renderRunSheet(<TopStoriesBoard stream={{ connection, scheduleFrame: frames.scheduleFrame }} />)
    expect(await screen.findByTestId('board-load-failed'))
      .toHaveTextContent('could not be loaded')
    expect(screen.queryByText(/No pinned stories/)).not.toBeInTheDocument()
    expect(screen.queryByText(/No other story/)).not.toBeInTheDocument()
    expect(screen.queryByText(/none is published/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Participants see/)).not.toBeInTheDocument()
    expect(screen.queryByTestId('board-divider')).not.toBeInTheDocument()
    expect(screen.queryByTestId('board-add')).not.toBeInTheDocument()
    expect(screen.queryByTestId('board-error')).not.toBeInTheDocument()
  })

  it('says so when the outlet settings cannot be read', async () => {
    vi.spyOn(contentMock, 'outlets').mockRejectedValue(new Error('down'))
    await mount()
    expect(await screen.findByTestId('board-outlets-error'))
      .toHaveTextContent('switched-off outlet')
  })

  it('picks up a switched-off outlet on the poll', async () => {
    const outlets = await contentMock.outlets()
    await mount()
    expect(screen.queryByTestId('board-hidden')).not.toBeInTheDocument()
    vi.spyOn(contentMock, 'outlets')
      .mockResolvedValue(outlets.map(outlet => ({ ...outlet, enabled: false })))
    await waitFor(
      () => expect(screen.getAllByTestId('board-hidden')[0]).toHaveTextContent('Outlet off'),
      { timeout: 7000 },
    )
    expect(screen.queryByTestId('board-lead')).not.toBeInTheDocument()
  }, 30_000)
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

describe('TopStoriesBoard: the Portal channel', () => {
  /** Resolves once the board's channel list has been read, so an absence check is not vacuous. */
  async function channelListRead(get: MockInstance<typeof api.get>): Promise<void> {
    await waitFor(() => expect(get.mock.calls.some(call => call[0] === '/channel-nav-config')).toBe(true))
    const index = get.mock.calls.findIndex(call => call[0] === '/channel-nav-config')
    await act(async () => { await get.mock.results[index]?.value })
  }

  it('says when Portal is off, that pins still lead News homes, and still lets a controller curate', async () => {
    setPortalSetupMockChannels(['social', 'news'])
    await mount()
    const notice = await screen.findByTestId('portal-channel-off')
    expect(notice).toHaveTextContent('Portal is off for this exercise.')
    expect(notice).toHaveTextContent("Pins still apply now: each News outlet's home leads with its newest pinned story.")
    expect(notice).toHaveTextContent('Pin order only matters on the portal.')
    expect(notice).not.toHaveTextContent('show once Portal is on')
    expect(screen.getByRole('list', { name: 'Pinned stories' })).toBeInTheDocument()
    const results = await axe.run(screen.getByTestId('top-stories-board'), { rules: { 'color-contrast': { enabled: false } } })
    expect(results.violations).toEqual([])
  })

  it('says pins change nothing participants see when News is off too', async () => {
    setPortalSetupMockChannels(['social'])
    await mount()
    const notice = await screen.findByTestId('portal-channel-off')
    expect(notice).toHaveTextContent('News is off too, so pins change nothing participants see')
    expect(notice).not.toHaveTextContent('Pins still apply now')
  })

  it('shows no notice while Portal is on, once the channel list has been read', async () => {
    const get = vi.spyOn(api, 'get')
    await mount()
    await channelListRead(get)
    expect(screen.queryByTestId('portal-channel-off')).not.toBeInTheDocument()
  })
})

/**
 * features/controller/runSheet/RunSheetReserve.test.tsx
 * ---------------------------------------------------------------------------
 * Back-pocket injects on the run sheet (#681), against the REAL in-memory mock:
 *  - Reserve is its own section, after the timeline, with no T+N;
 *  - it is never "next" and never counted as due;
 *  - Fire (button and F key) asks first; Cancel changes nothing; it is unavailable under FREEZE;
 *  - an item moves between the timeline and Reserve before it fires, never after;
 *  - the arrows reorder within a section only;
 *  - a read-only viewer sees the section and gets no actions.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { RunSheetPanel } from './RunSheetPanel'
import { injectMock } from './injectMock'
import { InjectConflictError } from './injectErrors'
import { canMoveReserve, firstPending } from './injectRules'
import { makeItem, renderRunSheet } from './runSheetTestHarness'
import type { InjectItemDto, InjectItemWrite } from './types'

const access = vi.hoisted(() => ({ control: true, edit: true }))
vi.mock('@/features/controller/access/useCanControl', () => ({
  useCanControl: () => access.control,
  useCanEditContent: () => access.edit,
  useCanStaffPost: () => access.control,
  useCanStaffPin: () => access.control,
}))
const badge = vi.hoisted(() => vi.fn())
vi.mock('../console/paneBadges', () => ({ usePublishPaneBadge: badge }))

const single = (title: string, extra: Partial<InjectItemWrite> = {}): InjectItemWrite => ({
  kind: 'post',
  title,
  posts: [{ personaId: 'persona-fairhavenwater', text: `${title} text` }],
  ...extra,
})

const itemOf = (title: string): InjectItemDto => {
  const found = injectMock.snapshot().items.find(i => i.title === title)
  if (!found) throw new Error(`no item ${title}`)
  return found
}
const titlesIn = (list: string): (string | null)[] => {
  const element = screen.queryByRole('list', { name: list })
  return element
    ? within(element).getAllByTestId('row-title').map(title => title.textContent)
    : []
}
const rowOf = (title: string): HTMLElement => {
  const row = screen
    .getAllByTestId('run-sheet-row')
    .find(r => within(r).getByTestId('row-title').textContent === title)
  if (!row) throw new Error(`no row ${title}`)
  return row
}
const press = (name: string): void => {
  fireEvent.click(screen.getByRole('button', { name }))
}
async function mountPanel(): Promise<void> {
  renderRunSheet(<RunSheetPanel />)
  await screen.findAllByTestId('run-sheet-row')
}

beforeEach(() => {
  window.localStorage.clear()
  access.control = true
  access.edit = true
  badge.mockClear()
  injectMock.reset({
    seed: [
      single('Spare one', { isReserve: true, plannedMinute: 3 }),
      single('Alpha', { plannedMinute: 0 }),
      single('Bravo', { plannedMinute: 5 }),
      single('Spare two', { isReserve: true }),
    ],
  })
})
afterEach(() => {
  injectMock.dispose()
  vi.restoreAllMocks()
})

describe('Reserve on the run sheet (#681)', () => {
  it('is its own section after the timeline, with no T+N and no Hold', async () => {
    await mountPanel()
    expect(titlesIn('Run sheet items')).toEqual(['Alpha', 'Bravo'])
    expect(titlesIn('Reserve items')).toEqual(['Spare one', 'Spare two'])
    expect(screen.getByRole('heading', { name: 'RESERVE' })).toBeInTheDocument()
    expect(within(rowOf('Spare one')).queryByTestId('planned-minute')).toBeNull()
    expect(within(rowOf('Alpha')).getByTestId('planned-minute')).toHaveTextContent('T+0')
    expect(screen.queryByRole('button', { name: 'Hold Spare one' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Hold Alpha' })).toBeInTheDocument()
  })

  it('H holds a timeline item but not a pending reserve item', async () => {
    const hold = vi.spyOn(injectMock, 'hold')
    await mountPanel()
    for (const title of ['Spare one', 'Alpha']) {
      fireEvent.focus(rowOf(title))
      fireEvent.keyDown(rowOf(title), { key: 'h' })
    }
    await waitFor(() => expect(itemOf('Alpha').status).toBe('held'))
    expect(hold).toHaveBeenCalledOnce()
    expect(itemOf('Spare one').status).toBe('pending')
  })

  it('is never next and never due, even when nothing else is left', async () => {
    await mountPanel()
    expect(badge).toHaveBeenLastCalledWith('runSheet', 2)
    expect(screen.getByTestId('next-target')).toHaveTextContent('Next: Alpha')
    press('Fire next pending item')
    await waitFor(() => expect(itemOf('Alpha').status).toBe('fired'))
    await waitFor(() => expect(screen.getByTestId('next-target')).toHaveTextContent('Bravo'))
    press('Fire next pending item')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Fire next pending item' })).toBeDisabled())
    expect(badge).toHaveBeenLastCalledWith('runSheet', 0)
    fireEvent.keyDown(rowOf('Bravo'), { key: 'n' })
    expect(await screen.findByText('Nothing pending on the timeline in this view.')).toBeVisible()
    expect(itemOf('Spare one').status).toBe('pending')
  })

  it('Fire asks first: Cancel changes nothing, Fire posts it and focus returns to the row', async () => {
    await mountPanel()
    press('Fire Spare one')
    const dialog = screen.getByRole('dialog', { name: 'Fire "Spare one" now?' })
    expect(within(dialog).getByRole('button', { name: 'Fire' })).toHaveFocus()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(itemOf('Spare one').status).toBe('pending')

    // The F key asks too.
    fireEvent.keyDown(rowOf('Spare one'), { key: 'f' })
    fireEvent.focus(rowOf('Spare one'))
    fireEvent.keyDown(rowOf('Spare one'), { key: 'f' })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Fire' }))
    await waitFor(() => expect(itemOf('Spare one').status).toBe('fired'))
    await waitFor(() => expect(rowOf('Spare one')).toHaveFocus())
    expect(titlesIn('Reserve items')).toContain('Spare one')
    expect(screen.queryByRole('button', { name: 'Move Spare one to the timeline' })).toBeNull()
  })

  it('a timeline item still fires without asking', async () => {
    await mountPanel()
    press('Fire Alpha')
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(itemOf('Alpha').status).toBe('fired'))
  })

  it('a freeze that starts while the confirm is open blocks it, with the reason', async () => {
    await mountPanel()
    press('Fire Spare one')
    injectMock.setPauseTier('freeze')
    const dialog = screen.getByRole('dialog')
    await waitFor(
      () => expect(within(dialog).getByRole('button', { name: 'Fire' })).toBeDisabled(),
      { timeout: 5000 },
    )
    expect(dialog).toHaveTextContent('World frozen')
  })

  it('moves an item to Reserve and back, keeping its planned minute, and says so', async () => {
    await mountPanel()
    press('Move Bravo to Reserve')
    await waitFor(() =>
      expect(titlesIn('Reserve items')).toEqual(['Spare one', 'Bravo', 'Spare two']))
    expect(screen.getByText('"Bravo" moved to Reserve.')).toBeInTheDocument()
    await waitFor(() => expect(rowOf('Bravo')).toHaveFocus())
    press('Move Bravo to the timeline')
    await waitFor(() => expect(titlesIn('Run sheet items')).toEqual(['Alpha', 'Bravo']))
    expect(within(rowOf('Bravo')).getByTestId('planned-minute')).toHaveTextContent('T+5')
  })

  it('the arrows reorder within a section and never cross it', async () => {
    await mountPanel()
    expect(screen.getByRole('button', { name: 'Move Alpha up' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Move Bravo down' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Move Spare one up' })).toBeDisabled()
    press('Move Spare one down')
    await waitFor(() => expect(titlesIn('Reserve items')).toEqual(['Spare two', 'Spare one']))
    expect(titlesIn('Run sheet items')).toEqual(['Alpha', 'Bravo'])
  })

  it('the Reserve button goes to the section and counts what is left', async () => {
    await mountPanel()
    press('Go to Reserve (2 not fired)')
    expect(screen.getByRole('heading', { name: 'RESERVE' })).toHaveFocus()
    press('Skip Spare two')
    expect(await screen.findByRole('button', { name: 'Go to Reserve (1 not fired)' })).toBeVisible()
  })

  it('a read-only viewer sees the section and gets no actions', async () => {
    access.control = false
    access.edit = false
    await mountPanel()
    const buttons = within(rowOf('Spare one')).getAllByRole('button')
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual(['View Spare one'])
    fireEvent.focus(rowOf('Spare one'))
    fireEvent.keyDown(rowOf('Spare one'), { key: 'f' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('Reserve rules (#681)', () => {
  it('firstPending passes over Reserve; an item with no flag is on the timeline', () => {
    const spare = makeItem({ id: 'a', isReserve: true })
    const plain = makeItem({ id: 'b' })
    expect(firstPending([spare, plain])?.id).toBe('b')
    expect(firstPending([spare])).toBeUndefined()
  })

  it('moving is offered only before the first release', () => {
    expect(canMoveReserve(makeItem({ status: 'pending' }))).toBe(true)
    expect(canMoveReserve(makeItem({ status: 'held' }))).toBe(true)
    expect(canMoveReserve(makeItem({ status: 'skipped' }))).toBe(true)
    expect(canMoveReserve(makeItem({ status: 'fired' }))).toBe(false)
    expect(canMoveReserve(makeItem({ status: 'failed' }))).toBe(false)
    expect(canMoveReserve(makeItem({ status: 'held', firedByHumanId: 'human-1' }))).toBe(false)
  })

  it('the mock refuses a move after firing, and a stale one', async () => {
    const alpha = itemOf('Alpha')
    await injectMock.fire(alpha.id)
    await expect(injectMock.setReserve(alpha.id, true, itemOf('Alpha').version))
      .rejects.toThrow('already been fired')
    await expect(injectMock.setReserve(itemOf('Bravo').id, true, 99))
      .rejects.toBeInstanceOf(InjectConflictError)
  })
})

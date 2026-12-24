import { describe, it, expect } from 'vitest'
import { MOCK_STAFF_CONTENT } from '@/features/channels/mocks'
import type { ChannelContentStaffDto } from '@/features/channels/contract'
import { PORTAL_SLOTS, buildBoard, movedIds } from './boardModel'

const base = MOCK_STAFF_CONTENT.find(item => item.channelId === 'news') as ChannelContentStaffDto

function story(
  id: string,
  minute: number,
  overrides: Partial<ChannelContentStaffDto> = {},
): ChannelContentStaffDto {
  return {
    ...base,
    id,
    channelId: 'news',
    status: 'published',
    featuredRank: null,
    publishedScenarioTime: `2026-12-02T14:${String(minute).padStart(2, '0')}:00Z`,
    ...overrides,
  }
}

const ids = (rows: readonly { item: ChannelContentStaffDto }[]) => rows.map(row => row.item.id)

describe('buildBoard', () => {
  it('orders featured by rank (ties by recency), then the rest newest first', () => {
    const board = buildBoard([
      story('old', 1),
      story('second', 2, { featuredRank: 2 }),
      story('new', 30),
      story('first', 0, { featuredRank: 1 }),
      story('tie-newer', 9, { featuredRank: 2 }),
    ])
    expect(ids(board.pinned)).toEqual(['first', 'tie-newer', 'second'])
    expect(ids(board.fallback)).toEqual(['new', 'old'])
    expect(board.pinned.map(row => row.isLead)).toEqual([true, false, false])
    expect(board.fallback.some(row => row.isLead)).toBe(false)
    expect(board.nextRank).toBe(3)
  })

  it('leads with the most recent story when nothing is pinned', () => {
    const board = buildBoard([story('a', 1), story('b', 2)])
    expect(board.fallback.map(row => [row.item.id, row.isLead])).toEqual([['b', true], ['a', false]])
    expect(board.nextRank).toBe(1)
  })

  it('leaves out retracted, draft, scheduled and other-channel items, pinned or not', () => {
    const board = buildBoard([
      story('retracted', 1, { status: 'retracted', featuredRank: 1 }),
      story('draft', 2, { status: 'draft' }),
      story('scheduled', 3, { status: 'scheduled', featuredRank: 2 }),
      story('press', 4, { channelId: 'press', featuredRank: 1 }),
    ])
    expect([...board.pinned, ...board.fallback]).toEqual([])
    expect(board.addable).toEqual([])
    expect(board.nextRank).toBe(1)
  })

  it('fills only the portal slots, and skips a switched-off outlet for the lead', () => {
    const off = { ...base.outlet, id: 'off' }
    const many = Array.from({ length: 10 }, (_, index) => story(`s${index}`, index))
    const board = buildBoard(
      [story('hidden', 50, { featuredRank: 1, outlet: off }), ...many],
      new Set(['off']),
    )
    expect(board.pinned[0]).toMatchObject({ onPortal: false, isLead: false, outletOff: true })
    expect(board.fallback).toHaveLength(PORTAL_SLOTS)
    expect(board.fallback[0]).toMatchObject({ isLead: true })
    expect(board.fallback[0]?.item.id).toBe('s9')
    expect(board.addable).toHaveLength(10)
  })
})

describe('movedIds', () => {
  it('swaps with the neighbour and refuses past either end', () => {
    expect(movedIds(['a', 'b', 'c'], 'b', 'up')).toEqual(['b', 'a', 'c'])
    expect(movedIds(['a', 'b', 'c'], 'b', 'down')).toEqual(['a', 'c', 'b'])
    expect(movedIds(['a', 'b'], 'a', 'up')).toBeNull()
    expect(movedIds(['a', 'b'], 'b', 'down')).toBeNull()
    expect(movedIds(['a'], 'zzz', 'down')).toBeNull()
  })
})

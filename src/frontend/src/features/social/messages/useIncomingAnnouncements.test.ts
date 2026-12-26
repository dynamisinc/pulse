/**
 * features/social/messages/useIncomingAnnouncements.test.ts
 * A burst is spoken as a batch, never one announcement per message.
 */
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANNOUNCE_BATCH_MS, useIncomingAnnouncements } from './useIncomingAnnouncements'
import type { DmConversation } from './types'

const conversation = (id: string, unreadCount: number): DmConversation => ({
  id,
  counterpart: { personaId: id, handle: id, displayName: id, verified: false },
  lastMessage: null,
  unreadCount,
})

const closed = { counterpartId: undefined, name: '', messages: undefined }

afterEach(() => vi.useRealTimers())

describe('useIncomingAnnouncements', () => {
  it('speaks the first arrival, batches the rest, then clears', () => {
    vi.useFakeTimers()
    const { result, rerender } = renderHook(
      ({ list }) => useIncomingAnnouncements(list, closed),
      { initialProps: { list: [conversation('Ann', 4), conversation('Bo', 0)] } },
    )
    expect(result.current.text).toBe('')

    rerender({ list: [conversation('Ann', 5), conversation('Bo', 0)] })
    expect(result.current.text).toBe('New message from Ann')
    rerender({ list: [conversation('Ann', 7), conversation('Bo', 0)] })
    rerender({ list: [conversation('Ann', 7), conversation('Bo', 3)] })
    expect(result.current.text).toBe('New message from Ann')

    act(() => { vi.advanceTimersByTime(ANNOUNCE_BATCH_MS) })
    expect(result.current.text).toBe('5 new messages')
    act(() => { vi.advanceTimersByTime(ANNOUNCE_BATCH_MS) })
    expect(result.current.text).toBe('')
  })

  it('marks a repeat of the same words as a new batch', () => {
    vi.useFakeTimers()
    const { result, rerender } = renderHook(
      ({ unread }) => useIncomingAnnouncements([conversation('Ann', unread)], closed),
      { initialProps: { unread: 0 } },
    )
    rerender({ unread: 1 })
    const first = result.current
    rerender({ unread: 2 })
    act(() => { vi.advanceTimersByTime(ANNOUNCE_BATCH_MS) })
    expect(result.current.text).toBe(first.text)
    expect(result.current.batch).toBeGreaterThan(first.batch)
  })
})

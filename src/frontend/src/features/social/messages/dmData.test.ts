/**
 * features/social/messages/dmData.test.ts
 * The data seam: page merging leaves no silent gap, and malformed rows are rejected.
 */
import type { AxiosResponse } from 'axios'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { mergeNewestPage } from './dmQueries'
import { listConversations, listMessages } from './dmService'
import type { DmMessage } from './types'

const message = (sequence: number): DmMessage => ({
  id: `m${sequence}`,
  sequence,
  senderPersonaId: 'p',
  fromSelf: false,
  body: 'b',
  scenarioTime: '2033-09-04T14:00:00Z',
})

const sequences = (list: readonly DmMessage[]) => list.map(m => m.sequence)

afterEach(() => vi.restoreAllMocks())

describe('mergeNewestPage', () => {
  it('keeps older rows when the new page overlaps or follows on', () => {
    const held = [message(1), message(2), message(3)]
    expect(sequences(mergeNewestPage(held, [message(3), message(4)]))).toEqual([1, 2, 3, 4])
    expect(sequences(mergeNewestPage(held, [message(4)]))).toEqual([1, 2, 3, 4])
  })

  it('drops the held rows when a gap opened, rather than hiding it', () => {
    const held = [message(1), message(2)]
    expect(sequences(mergeNewestPage(held, [message(4), message(5)]))).toEqual([4, 5])
  })
})

describe('malformed rows are rejected', () => {
  const answer = (data: unknown) =>
    vi.spyOn(api, 'get').mockResolvedValue({ data } as AxiosResponse)
  const row = {
    id: 'c',
    counterpart: { personaId: 'p', handle: 'h', displayName: 'd', verified: false },
    lastMessage: null,
    unreadCount: 0,
  }

  it('accepts a well-formed row, with or without a last message', async () => {
    answer([row, { ...row, lastMessage: { preview: 'x', scenarioTime: 't', fromSelf: true } }])
    await expect(listConversations()).resolves.toHaveLength(2)
  })

  it.each([
    ['no lastMessage field', { ...row, lastMessage: undefined }],
    ['a partial lastMessage', { ...row, lastMessage: { preview: 'x' } }],
    ['no verified flag', { ...row, counterpart: { ...row.counterpart, verified: undefined } }],
  ])('conversation with %s', async (_name, bad) => {
    answer([bad])
    await expect(listConversations()).rejects.toThrow('malformed')
  })

  it('message without a senderPersonaId', async () => {
    answer([{ ...message(1), senderPersonaId: undefined }])
    await expect(listMessages('c')).rejects.toThrow('malformed')
  })
})

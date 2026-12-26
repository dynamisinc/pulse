/**
 * features/social/messages/dmOutbox.test.ts
 * How local sends are reconciled with the thread read: never shown twice.
 */
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  mergeThread, resetDmOutbox, settleOutbox, useDmClaimedIds, type OutboxEntry,
} from './dmOutbox'
import type { DmMessage } from './types'

const server = (sequence: number, body: string, fromSelf = true): DmMessage => ({
  id: `m${sequence}`,
  sequence,
  senderPersonaId: 'p',
  fromSelf,
  body,
  scenarioTime: '2033-09-04T14:00:00Z',
})

const entry = (patch: Partial<OutboxEntry>): OutboxEntry => ({
  clientMessageId: 'c1',
  exerciseId: 'ex',
  personaId: 'me',
  recipientPersonaId: 'them',
  body: 'ok',
  scenarioTime: '2033-09-04T14:00:00Z',
  afterSequence: 1,
  status: 'failed',
  unknownOutcome: true,
  ...patch,
})

describe('mergeThread', () => {
  it('drops an unanswered send once the server shows it was stored', () => {
    const merged = mergeThread([server(1, 'hi', false), server(2, 'ok')], [entry({})])
    expect(merged.rows).toHaveLength(2)
    expect(merged.covered).toEqual([{ clientMessageId: 'c1', messageId: 'm2' }])
  })

  it('keeps a refused send, and an older identical message does not absorb a new one', () => {
    expect(mergeThread([server(2, 'ok')], [entry({ unknownOutcome: false })]).rows).toHaveLength(2)
    expect(mergeThread([server(1, 'ok')], [entry({})]).rows).toHaveLength(2)
  })

  it('does not let one stored message cover two identical sends', () => {
    const first = entry({ clientMessageId: 'c0', status: 'sent', message: server(2, 'ok') })
    const merged = mergeThread([server(2, 'ok')], [first, entry({})])
    expect(merged.rows.map(row => row.pending?.clientMessageId)).toEqual([undefined, 'c1'])
    expect(merged.covered).toEqual([{ clientMessageId: 'c0', messageId: 'm2' }])
  })
})

describe('a failed repeat survives the next pass', () => {
  /** What the thread does: merge, settle what is covered, merge again. */
  function twoPasses(outbox: OutboxEntry[]) {
    const read = [server(1, 'hi', false), server(2, 'ok')]
    const first = mergeThread(read, outbox)
    const gone = first.covered.map(c => c.clientMessageId)
    const claimed = new Set(first.covered.map(c => c.messageId))
    return mergeThread(read, outbox.filter(e => !gone.includes(e.clientMessageId)), claimed)
  }

  it.each([
    // "ok" stored, then a second "ok" sent before the read showed the first.
    ['after an accepted send', entry({
      clientMessageId: 'c0', status: 'sent', message: server(2, 'ok'),
    })],
    // A quick double send where neither answered and only one was stored.
    ['after an unanswered send', entry({ clientMessageId: 'c0' })],
  ])('%s', (_name, first) => {
    const merged = twoPasses([first, entry({})])
    expect(merged.rows.map(row => row.pending?.clientMessageId))
      .toEqual([undefined, undefined, 'c1'])
    expect(merged.covered).toEqual([])
  })
})

describe('claimed ids in the store', () => {
  it('records what a settle claimed, and forgets it on reset', () => {
    const { result } = renderHook(() => useDmClaimedIds())
    act(() => settleOutbox([{ clientMessageId: 'c1', messageId: 'm2' }]))
    expect([...result.current]).toEqual(['m2'])
    act(() => resetDmOutbox())
    expect(result.current.size).toBe(0)
  })
})

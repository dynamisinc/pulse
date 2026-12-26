/**
 * features/social/messages/dmMock.test.ts
 * The mock orders the list as the server does: by last activity, not scenario time.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { resetDmMock } from './dmMock'
import { listConversations, sendMessage } from './dmService'

const at = (iso: string) => setExerciseClock({ scenarioNow: () => new Date(iso) })
const order = async () => (await listConversations()).map(c => c.id)
const sendToOldest = () => sendMessage({
  recipientPersonaId: 'persona-fulcoem', body: 'Thanks', clientMessageId: 'c1',
})

beforeEach(() => resetDmMock())
afterEach(() => resetExerciseClock())

describe('dmMock conversation order', () => {
  it('moves the oldest conversation to the top when written to', async () => {
    at('2026-12-26T16:00:00Z')
    expect(await order()).toEqual(['dm-newsline7', 'dm-mvega', 'dm-fulcoem'])
    await sendToOldest()
    expect(await order()).toEqual(['dm-fulcoem', 'dm-newsline7', 'dm-mvega'])
  })

  it('is not reordered by a scenario clock that jumped back', async () => {
    at('2033-09-04T14:30:00Z')
    await order()
    at('2030-01-01T00:00:00Z')
    await sendToOldest()
    expect((await order())[0]).toBe('dm-fulcoem')
  })
})

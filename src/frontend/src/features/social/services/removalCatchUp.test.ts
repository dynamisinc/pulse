/**
 * features/social/services/removalCatchUp.test.ts
 * ---------------------------------------------------------------------------
 * Which held posts are recorded as taken down after an outage, and - as important - which are not
 * (CTL-025, #462). A scripted server applies the real endpoint's order, cursor and page size.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HubConnectionState } from '@/core/realtime/connection'
import type { RealtimeStateListener, RealtimeStateReason } from '@/core/realtime/connection'
import type { HeldPost } from './heldPosts'
import type { PostPageRequest } from './postPaging'
import {
  CATCH_UP_SPREAD_MS,
  createRemovalCatchUp,
  DOWN_CHECK_MS,
  FIRST_CONNECT_GRACE_MS,
  MAX_READS,
  READ_DEADLINE_MS,
  RETRY_MAX_MS,
  RETRY_MS,
  SETTLE_MS,
  type RemovalCatchUp,
} from './removalCatchUp'

const START = Date.parse('2033-09-04T12:00:00Z')
/** Post `n`, one minute after post `n - 1`. */
const post = (n: number, id = `p${n}`): HeldPost => ({
  id, scenarioTime: new Date(START + n * 60_000).toISOString(),
})
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => post(from + index))

/** Ticks past the millisecond, which `Date` drops. */
const exact = (iso: string) => {
  const [whole = '', fraction = ''] = iso.replace('Z', '').split('.')
  return `${whole}.${fraction.padEnd(7, '0')}`
}

let server: HeldPost[]
let held: HeldPost[]
let removed: Set<string>
let signedIn: boolean
let state: HubConnectionState
let lost: boolean
let listener: RealtimeStateListener
let registered: () => void
let catchUp: RemovalCatchUp
const caughtUp = vi.fn()

function serve(page: PostPageRequest): Promise<readonly HeldPost[]> {
  const before = page.before === undefined ? '~' : exact(page.before)
  return Promise.resolve(server
    .filter(({ id, scenarioTime }) => {
      const time = exact(scenarioTime)
      return time < before
        || (time === before && page.beforeId !== undefined && id < page.beforeId)
    })
    .sort((a, b) => exact(b.scenarioTime).localeCompare(exact(a.scenarioTime))
      || (a.id < b.id ? 1 : -1))
    .slice(0, page.take))
}
const readPage = vi.fn(serve)

function go(next: HubConnectionState, reason?: RealtimeStateReason) {
  state = next
  lost = next !== HubConnectionState.Connected && reason !== 'stopped'
  listener(next, reason)
}
const drop = () => go(HubConnectionState.Reconnecting)
const reconnect = () => go(HubConnectionState.Connected)
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const takeDown = (...ids: string[]) => {
  server = server.filter(({ id }) => !ids.includes(id))
}

beforeEach(() => {
  vi.useFakeTimers()
  server = []
  held = []
  removed = new Set()
  signedIn = true
  state = HubConnectionState.Connected
  lost = false
  readPage.mockClear()
  caughtUp.mockClear()
  catchUp = createRemovalCatchUp({
    connection: {
      get state() { return state },
      get lost() { return lost },
      onStateChange: next => { listener = next; return () => {} },
    },
    readPage,
    held: { getAll: () => held, onRegister: next => { registered = next; return () => {} } },
    removed: {
      has: id => removed.has(id),
      addAll: ids => { for (const id of ids) removed.add(id) },
    },
    canRead: () => signedIn,
    onCaughtUp: caughtUp,
  })
})
afterEach(() => {
  catchUp.reset()
  vi.useRealTimers()
})

describe('after an outage', () => {
  it('records the held posts the server no longer lists, and only those', async () => {
    server = range(1, 300)
    held = [...range(251, 300), post(120), post(3)]
    drop()
    takeDown('p300', 'p260', 'p120', 'p7')
    reconnect()
    await pass(CATCH_UP_SPREAD_MS)

    expect([...removed].sort()).toEqual(['p120', 'p260', 'p300'])
    expect(caughtUp).toHaveBeenCalledTimes(1)
  })

  it('reads only around what is held', async () => {
    server = range(1, 2000)
    held = [...range(1951, 2000), post(1000), post(5)]
    drop()
    reconnect()
    await pass(CATCH_UP_SPREAD_MS)

    expect(readPage).toHaveBeenCalledTimes(3)
    expect(removed.size).toBe(0)
  })

  it('finds every removal when all posts are gone', async () => {
    server = range(1, 40)
    held = range(1, 40)
    drop()
    server = []
    reconnect()
    await pass(CATCH_UP_SPREAD_MS)
    expect(removed.size).toBe(40)
    expect(readPage).toHaveBeenCalledTimes(1)
  })

  it('tells posts that share an instant apart, across a page boundary', async () => {
    const tied = Array.from({ length: 120 }, (_, n) => post(5, `t${String(n).padStart(3, '0')}`))
    server = [...tied, ...range(1, 4)]
    held = [tied[2], tied[60], tied[100], post(1)] as HeldPost[]
    drop()
    takeDown('t060')
    reconnect()
    await pass(CATCH_UP_SPREAD_MS)
    expect([...removed]).toEqual(['t060'])
  })

  it('handles more digits than a millisecond', async () => {
    const at = (digits: string, id: string): HeldPost =>
      ({ id, scenarioTime: `2033-09-04T12:05:00.${digits}Z` })
    server = Array.from({ length: 70 }, (_, n) =>
      at(`1234${String(999 - n).padStart(3, '0')}`, `d${n}`))
    held = server.filter((_, n) => n % 9 === 0)
    drop()
    takeDown('d0', 'd63')
    reconnect()
    await pass(CATCH_UP_SPREAD_MS)
    expect([...removed].sort()).toEqual(['d0', 'd63'])
  })

  it('does not judge a post that arrives during the read', async () => {
    server = range(1, 3)
    held = range(1, 3)
    readPage.mockImplementationOnce(() => {
      held = [...held, post(2, 'mine')]
      return Promise.resolve(range(1, 3).reverse())
    })
    drop()
    reconnect()
    await pass(CATCH_UP_SPREAD_MS)
    expect(removed.size).toBe(0)
  })

  it('looks once more for posts a slow read brought in, then stops', async () => {
    server = range(1, 3)
    held = range(1, 2)
    drop()
    reconnect()
    await pass(CATCH_UP_SPREAD_MS)
    expect(readPage).toHaveBeenCalledTimes(1)

    held = range(1, 3)
    takeDown('p3') // its push was missed: the read that brought it began during the outage
    await pass(SETTLE_MS + CATCH_UP_SPREAD_MS)
    expect([...removed]).toEqual(['p3'])
    expect(readPage).toHaveBeenCalledTimes(2)
    await pass(10 * 60_000)
    expect(readPage).toHaveBeenCalledTimes(2)
    expect(caughtUp).toHaveBeenCalledTimes(1)
  })

  it('judges nothing from a failed read, and tries again', async () => {
    server = range(1, 3)
    held = range(1, 3)
    drop()
    takeDown('p2')
    readPage.mockRejectedValueOnce(new Error('malformed'))
    reconnect()
    await pass(CATCH_UP_SPREAD_MS)
    expect(removed.size).toBe(0)
    await pass(RETRY_MS + CATCH_UP_SPREAD_MS)
    expect([...removed]).toEqual(['p2'])
  })

  it('gives up on a read that never answers, ignores a late answer, and tries again', async () => {
    server = range(1, 3)
    held = range(1, 3)
    let late: (page: readonly HeldPost[]) => void = () => {}
    readPage.mockImplementationOnce(() => new Promise(resolve => { late = resolve }))
    drop()
    takeDown('p2')
    reconnect()
    await pass(CATCH_UP_SPREAD_MS + READ_DEADLINE_MS)
    late([])
    await pass(0)
    expect(removed.size).toBe(0)
    await pass(RETRY_MS + CATCH_UP_SPREAD_MS)
    expect([...removed]).toEqual(['p2'])
  })

  it('asks a failing server ever less often, and never from a hidden tab', async () => {
    held = range(1, 3)
    readPage.mockImplementation(() => Promise.reject(new Error('503')))
    try {
      drop()
      reconnect()
      await pass(10 * 60_000)
      const asked = readPage.mock.calls.length
      expect(asked).toBeGreaterThanOrEqual(600_000 / (RETRY_MAX_MS + CATCH_UP_SPREAD_MS))
      expect(asked).toBeLessThanOrEqual(15)

      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      await pass(10 * 60_000)
      expect(readPage).toHaveBeenCalledTimes(asked)

      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      await pass(CATCH_UP_SPREAD_MS)
      expect(readPage).toHaveBeenCalledTimes(asked + 1)
    } finally {
      vi.mocked(readPage).mockImplementation(serve)
      vi.restoreAllMocks()
    }
  })

  it('asks nothing when nothing is held', async () => {
    drop()
    reconnect()
    await pass(60_000)
    expect(readPage).not.toHaveBeenCalled()
  })

  it('spreads very scattered posts over several rounds', async () => {
    server = range(1, 4000)
    held = Array.from({ length: 15 }, (_, n) => post(1 + n * 250))
    drop()
    takeDown('p1')
    reconnect()
    await pass(CATCH_UP_SPREAD_MS)
    expect(readPage).toHaveBeenCalledTimes(MAX_READS)
    expect(caughtUp).not.toHaveBeenCalled()
    await pass(RETRY_MS + CATCH_UP_SPREAD_MS)
    expect(readPage).toHaveBeenCalledTimes(15)
    expect([...removed]).toEqual(['p1'])
  })

  it('looks again at everything after a second loss', async () => {
    server = range(1, 3)
    held = range(1, 3)
    drop()
    reconnect()
    await pass(CATCH_UP_SPREAD_MS)
    drop()
    takeDown('p1')
    reconnect()
    await pass(CATCH_UP_SPREAD_MS)
    expect([...removed]).toEqual(['p1'])
  })
})

describe('while only the live connection is down', () => {
  it('looks every half minute, at posts already looked at too', async () => {
    server = range(1, 3)
    held = range(1, 3)
    drop()
    await pass(DOWN_CHECK_MS + CATCH_UP_SPREAD_MS)
    expect(readPage).toHaveBeenCalledTimes(1)
    takeDown('p3')
    await pass(DOWN_CHECK_MS + CATCH_UP_SPREAD_MS)
    expect([...removed]).toEqual(['p3'])
  })

  it('leaves a hidden tab alone', async () => {
    held = range(1, 3)
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    drop()
    await pass(3 * DOWN_CHECK_MS)
    expect(readPage).not.toHaveBeenCalled()
    hidden.mockRestore()
  })
})

describe('the first connection of a page', () => {
  beforeEach(() => {
    server = range(1, 3)
    held = range(1, 3)
    state = HubConnectionState.Disconnected
  })

  it('costs nothing when it comes up promptly', async () => {
    registered()
    await pass(FIRST_CONNECT_GRACE_MS - 1)
    reconnect()
    await pass(60_000)
    expect(readPage).not.toHaveBeenCalled()
  })

  it('counts as a loss when it does not', async () => {
    registered()
    await pass(FIRST_CONNECT_GRACE_MS)
    takeDown('p2')
    reconnect()
    await pass(CATCH_UP_SPREAD_MS)
    expect([...removed]).toEqual(['p2'])
  })

  it('counts as a loss when the connection was lost before the page held anything', async () => {
    lost = true
    registered()
    takeDown('p2')
    reconnect()
    await pass(CATCH_UP_SPREAD_MS)
    expect([...removed]).toEqual(['p2'])
  })
})

describe('isolation (COR-001)', () => {
  beforeEach(() => {
    server = range(1, 3)
    held = range(1, 3)
  })

  it('asks nothing once another sign-in has replaced this page\'s', async () => {
    drop()
    signedIn = false
    reconnect()
    await pass(60_000)
    expect(readPage).not.toHaveBeenCalled()
  })

  it('ignores an answer that lands after the sign-in was replaced', async () => {
    readPage.mockImplementationOnce(() => {
      signedIn = false
      return Promise.resolve([]) // the other exercise lists none of these posts
    })
    drop()
    reconnect()
    await pass(60_000)
    expect(readPage).toHaveBeenCalledTimes(1)
    expect(removed.size).toBe(0)
  })

  it('ignores an answer that lands after the session was reset', async () => {
    let answer: (page: readonly HeldPost[]) => void = () => {}
    readPage.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    drop()
    reconnect()
    await pass(CATCH_UP_SPREAD_MS)
    catchUp.reset()
    answer([])
    await pass(60_000)
    expect(readPage).toHaveBeenCalledTimes(1)
    expect(removed.size).toBe(0)
  })

  it('a deliberate stop is a loss only while signed in', async () => {
    signedIn = false
    go(HubConnectionState.Disconnected, 'stopped')
    signedIn = true
    reconnect()
    await pass(60_000)
    expect(readPage).not.toHaveBeenCalled()

    go(HubConnectionState.Disconnected, 'stopped')
    takeDown('p2')
    reconnect()
    await pass(CATCH_UP_SPREAD_MS)
    expect([...removed]).toEqual(['p2'])
  })
})

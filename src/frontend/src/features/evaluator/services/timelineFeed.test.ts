/**
 * The live timeline's merge rules (story 06): merge by id, propagation of takedown / retraction to
 * the loaded original, gap reset, and older pages.
 */
import { describe, expect, it } from 'vitest'
import { page, row } from '../timeline.testKit'
import {
  appendEarlierPage,
  capFeed,
  mergeNewestPage,
  samePlace,
  TIMELINE_CEILING_ROWS,
  TIMELINE_MAX_ROWS,
} from './timelineFeed'

const ids = (items: { id: string }[]) => items.map(item => item.id)

describe('mergeNewestPage', () => {
  it('takes the first page as it is', () => {
    const feed = mergeNewestPage(undefined, page([row('b', 2), row('a', 1)], 'c1'))
    expect(ids(feed.items)).toEqual(['b', 'a'])
    expect(feed.nextBefore).toBe('c1')
    expect(feed.arrivals).toEqual({ seq: 0, count: 0 })
  })

  it('merges by id, newest first, keeping unchanged row objects and the paging position', () => {
    const first = mergeNewestPage(undefined, page([row('b', 2), row('a', 1)], 'c1'))
    const next = mergeNewestPage(first, page([row('c', 3), row('b', 2)], 'c2'))
    expect(ids(next.items)).toEqual(['c', 'b', 'a'])
    expect(next.items[1]).toBe(first.items[0])
    expect(next.nextBefore).toBe('c1')
    expect(next.arrivals).toEqual({ seq: 1, count: 1 })
    expect(next.generation).toBe(0)
  })

  it('orders a shared scenario instant: no wall time first, then wall, then id, descending', () => {
    const feed = mergeNewestPage(undefined, page([row('old', 5)]))
    const next = mergeNewestPage(feed, page([
      row('old', 5),
      row('none', 5, { wallClockTime: null }),
      row('later', 5, { wallClockTime: '2026-12-02T23:00:00Z' }),
      row('none-z', 5, { wallClockTime: null }),
      row('old-z', 5, { wallClockTime: row('old', 5).wallClockTime }),
    ]))
    expect(ids(next.items)).toEqual(['none-z', 'none', 'later', 'old-z', 'old'])
  })

  it('compares instants across offsets and below a millisecond, and ids ordinally', () => {
    const at = (id: string, scenarioTime: string) => row(id, 0, { scenarioTime })
    const feed = mergeNewestPage(undefined, page([at('anchor', '2031-03-05T09:00:00.0000000-05:00')]))
    const next = mergeNewestPage(feed, page([
      at('anchor', '2031-03-05T09:00:00.0000000-05:00'),
      at('a', '2031-03-05T10:00:00.0000001-05:00'),
      at('B', '2031-03-05T15:00:00.0000001+00:00'),
      at('z', '2031-03-05T10:00:00.0000000-05:00'),
      at('tick', '2031-03-05T10:00:00.0000002-05:00'),
    ]))
    // Ordinal, descending: 'a' is after 'B'.
    expect(ids(next.items)).toEqual(['tick', 'a', 'B', 'z', 'anchor'])
  })

  it('marks the loaded original when a takedown or a retraction arrives', () => {
    const story = row('content_published:x', 2, {
      kind: 'content_published',
      channel: 'news',
      target: { type: 'contentItem', id: 'x' },
    })
    const first = mergeNewestPage(undefined, page([row('anchor', 3), story, row('post:p', 1, {
      target: { type: 'post', id: 'p' },
    })]))
    const next = mergeNewestPage(first, page([
      row('takedown:p', 5, { kind: 'takedown', target: { type: 'post', id: 'p' } }),
      row('content_retracted:x', 4, {
        kind: 'content_retracted',
        channel: 'news',
        target: { type: 'contentItem', id: 'x' },
      }),
      row('anchor', 3),
    ], 'c2'))
    const held = (id: string) => next.items.find(item => item.id === id)
    expect(held('post:p')?.flags.takenDown).toBe(true)
    expect(held('content_published:x')?.flags.retracted).toBe(true)
    expect(held('anchor')?.flags).toMatchObject({ takenDown: false, retracted: false })
  })

  it('resets to the newest page when it shares no row with what is held', () => {
    const first = mergeNewestPage(undefined, page([row('b', 2), row('a', 1)], 'c1'))
    const next = mergeNewestPage(first, page([row('z', 30), row('y', 29)], 'c9'))
    expect(ids(next.items)).toEqual(['z', 'y'])
    expect(next.nextBefore).toBe('c9')
    expect(next.generation).toBe(1)
  })

  it('does not take a moved row for overlap: more than a page of arrivals is a gap', () => {
    const end = row('alert_end:x', 2, { kind: 'alert_expired', wallClockTime: null })
    const first = mergeNewestPage(undefined, page([end, row('a', 1)], 'c1'))
    const next = mergeNewestPage(first, page([
      row('alert_end:x', 300, { kind: 'alert_cleared', wallClockTime: null }),
      row('z', 299),
    ], 'c9'))
    expect(ids(next.items)).toEqual(['alert_end:x', 'z'])
    expect(next.generation).toBe(1)
    expect(next.nextBefore).toBe('c9')
  })

  it('counts a moved row as an arrival and re-sorts it', () => {
    const first = mergeNewestPage(undefined, page([row('b', 2), row('a', 1)], 'c1'))
    const next = mergeNewestPage(first, page([row('a', 3), row('b', 2)], 'c2'))
    expect(ids(next.items)).toEqual(['a', 'b'])
    expect(next.arrivals).toEqual({ seq: 1, count: 1 })
    expect(next.generation).toBe(0)
  })

  it('does not take another offset for the same instant as a move', () => {
    const held = row('a', 1, {
      scenarioTime: '2031-03-05T10:00:00.0000001-05:00',
      wallClockTime: '2026-12-02T20:00:00.0000000+00:00',
    })
    const reformatted = {
      ...held,
      scenarioTime: '2031-03-05T15:00:00.0000001+00:00',
      wallClockTime: '2026-12-02T20:00:00Z',
    }
    expect(samePlace(held, reformatted)).toBe(true)
    expect(samePlace(held, { ...held, wallClockTime: null })).toBe(false)
    expect(samePlace(held, { ...held, scenarioTime: '2031-03-05T10:00:00.0000002-05:00' }))
      .toBe(false)

    const first = mergeNewestPage(undefined, page([held], 'c1'))
    expect(mergeNewestPage(first, page([reformatted], 'c1')).arrivals.count).toBe(0)
  })

  it('fills an empty list without calling it a gap', () => {
    const first = mergeNewestPage(undefined, page([]))
    const next = mergeNewestPage(first, page([row('a', 1)], 'c1'))
    expect(next.generation).toBe(0)
    expect(next.nextBefore).toBe('c1')
    expect(next.arrivals.count).toBe(1)
  })
})

describe('rows the server stops returning', () => {
  it('drops one inside the newest page range, keeps older ones, ignores an empty page', () => {
    const first = mergeNewestPage(undefined, page([row('c', 3), row('b', 2), row('a', 1)]))
    const next = mergeNewestPage(first, page([row('d', 4), row('b', 2)], 'c2'))
    expect(ids(next.items)).toEqual(['d', 'b', 'a'])
    expect(mergeNewestPage(next, page([]))).toBe(next)
  })

  it('drops them at any depth when the newest page is the whole list', () => {
    const first = mergeNewestPage(undefined, page([row('c', 3), row('b', 2), row('a', 1)], 'c1'))
    const next = mergeNewestPage(first, page([row('d', 4), row('b', 2)]))
    expect(ids(next.items)).toEqual(['d', 'b'])
    expect(next.nextBefore).toBeNull()
  })
})

describe('appendEarlierPage', () => {
  it('appends older rows and records them as earlier', () => {
    const feed = mergeNewestPage(undefined, page([row('b', 20)], 'c1'))
    const next = appendEarlierPage(feed, page([row('a', 10)], null), new Set(['b']))
    expect(ids(next.items)).toEqual(['b', 'a'])
    expect(next.nextBefore).toBeNull()
    expect(next.earlierIds.has('a')).toBe(true)
  })

  it('marks older rows from a takedown that arrived while they were in flight', () => {
    const first = mergeNewestPage(undefined, page([row('b', 20)], 'c1'))
    const polled = mergeNewestPage(first, page([
      row('takedown:p', 30, { kind: 'takedown', target: { type: 'post', id: 'p' } }),
      row('b', 20),
    ]))
    const older = row('post:p', 10, { target: { type: 'post', id: 'p' } })
    const next = appendEarlierPage(polled, page([older]), new Set(['b']))
    expect(next.items.find(item => item.id === 'post:p')?.flags.takenDown).toBe(true)
  })
})

describe('row cap', () => {
  /** `count` rows, newest first, the newest at minute `newest`. */
  const run = (newest: number, count: number) =>
    Array.from({ length: count }, (_, i) => row(`r${newest - i}`, newest - i))

  /** Polls pages of 200 (overlapping by 100) until the newest row is `until`. */
  const pollUpTo = (until: number) => {
    let feed = mergeNewestPage(undefined, page(run(200, 200), 'after-1'))
    for (let newest = 300; newest <= until; newest += 100) {
      feed = mergeNewestPage(feed, page(run(newest, 200), `after-${newest - 199}`))
    }
    return feed
  }

  it('drops the oldest past the cap and pages from the last kept row', () => {
    const full = pollUpTo(1000)
    expect(full.items).toHaveLength(TIMELINE_MAX_ROWS)

    const over = pollUpTo(1100)
    expect(over.items).toHaveLength(TIMELINE_MAX_ROWS)
    expect(over.items[0]?.id).toBe('r1100')
    expect(over.items.at(-1)?.id).toBe('r101')
    // The server's own cursor for the page that ended at r101.
    expect(over.nextBefore).toBe('after-101')

    const again = appendEarlierPage(
      over,
      page(run(100, 100), null),
      new Set(ids(over.items)),
    )
    expect(again.items).toHaveLength(1100)
    expect(again.items.at(-1)?.id).toBe('r1')
    expect(again.nextBefore).toBeNull()
  })

  it.each([
    ['unheld', true],
    ['held, then released', false],
  ])('keeps "Load earlier" rows over a new polled row (%s)', (_name, trim) => {
    // A full list that has already been trimmed once, then 200 earlier rows.
    const full = pollUpTo(1100)
    const paged = appendEarlierPage(
      full,
      page(run(100, 100), 'after-older'),
      new Set(ids(full.items)),
    )
    expect(paged.items).toHaveLength(TIMELINE_MAX_ROWS + 100)

    const polled = mergeNewestPage(paged, page(run(1101, 200), 'after-902'), { trim })
    const released = capFeed(polled)
    expect(released.items).toHaveLength(TIMELINE_MAX_ROWS + 101)
    expect(released.items[0]?.id).toBe('r1101')
    expect(released.items.at(-1)?.id).toBe('r1')
    expect(released.earlierIds.size).toBe(100)
    expect(released.nextBefore).toBe('after-older')
  })

  it('gives up "Load earlier" rows past the hard ceiling, keeping a real cursor', () => {
    const full = pollUpTo(1100)
    let feed = appendEarlierPage(
      full,
      page(run(100, 100), 'after-older'),
      new Set(ids(full.items)),
    )
    let longest = feed.items.length
    for (let newest = 1200; newest <= 3100; newest += 100) {
      feed = mergeNewestPage(feed, page(run(newest, 200), `after-${newest - 199}`))
      longest = Math.max(longest, feed.items.length)
    }

    expect(longest).toBe(TIMELINE_CEILING_ROWS)
    expect(feed.items).toHaveLength(TIMELINE_MAX_ROWS)
    expect(feed.items[0]?.id).toBe('r3100')
    expect(feed.items.at(-1)?.id).toBe('r2101')
    expect(feed.earlierIds.size).toBe(0)
    // The server's own cursor for the page that ended at the last kept row.
    expect(feed.nextBefore).toBe('after-2101')
  })

  it.each([
    ['unheld', true],
    ['held, then released', false],
  ])('never cuts with the cursor of a row that has since moved (%s)', (_name, trim) => {
    const first = mergeNewestPage(undefined, page([row('keep', 30)], 'after-keep'))
    const second = mergeNewestPage(
      first,
      page([row('keep', 30), row('mover', 5)], 'after-mover-old'),
    )
    // `mover` moves newer, landing on the last place a cut can use; `tail` is just past it.
    const polled = mergeNewestPage(
      second,
      page([...run(1028, 998), row('keep', 30), row('mover', 20), row('tail', 10)], 'after-tail'),
      { trim },
    )
    const cut = capFeed(polled)

    expect(cut.items.at(-1)?.id).toBe('keep')
    expect(cut.items).toHaveLength(999)
    expect(cut.nextBefore).toBe('after-keep')
  })

  it('records no "Load earlier" cursor against a held row that sits elsewhere', () => {
    const feed = mergeNewestPage(undefined, page([row('keep', 30), row('mover', 20)], null))
    const next = appendEarlierPage(
      feed,
      page([row('mover', 5)], 'after-mover-5'),
      new Set(ids(feed.items)),
    )
    expect(next.cursors.has('mover')).toBe(false)
    expect(next.nextBefore).toBe('after-mover-5')
  })

  it('forgets the cursor of a row the server stops returning', () => {
    const first = mergeNewestPage(undefined, page([row('b', 2), row('a', 1)], 'c1'))
    const next = mergeNewestPage(first, page([row('c', 3), row('b', 2)]))
    expect(next.cursors.has('a')).toBe(false)
  })

  it('leaves the ceiling for the release of a held list', () => {
    const full = pollUpTo(1100)
    let feed = appendEarlierPage(
      full,
      page(run(100, 100), 'after-older'),
      new Set(ids(full.items)),
    )
    for (let newest = 1200; newest <= 3100; newest += 100) {
      feed = mergeNewestPage(
        feed,
        page(run(newest, 200), `after-${newest - 199}`),
        { trim: false },
      )
    }
    expect(feed.items).toHaveLength(3100)

    const released = capFeed(feed)
    expect(released.items).toHaveLength(TIMELINE_MAX_ROWS)
    expect(released.earlierIds.size).toBe(0)
    expect(released.nextBefore).toBe('after-2101')
  })

  it('caps again once a whole newest page has dropped every "Load earlier" row', () => {
    const full = pollUpTo(1100)
    const paged = appendEarlierPage(
      full,
      page([row('r100', 100), row('r99', 99)], 'after-r99'),
      new Set(ids(full.items)),
    )

    // A whole page (no older cursor) that omits one of the two.
    const one = mergeNewestPage(paged, page([...run(1100, 1000), row('r100', 100)]))
    expect(ids(one.items)).not.toContain('r99')
    expect([...one.earlierIds]).toEqual(['r100'])

    const none = mergeNewestPage(one, page(run(1100, 1000)))
    expect(none.earlierIds.size).toBe(0)
    expect(none.items).toHaveLength(TIMELINE_MAX_ROWS)

    const next = mergeNewestPage(none, page(run(1101, 200), 'after-902'))
    // 1,001 rows, cut after the deepest cursor within the cap: the page that ended at r201.
    expect(next.items).toHaveLength(901)
    expect(next.items[0]?.id).toBe('r1101')
    expect(next.items.at(-1)?.id).toBe('r201')
    expect(next.nextBefore).toBe('after-201')
  })
})

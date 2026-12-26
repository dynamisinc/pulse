/**
 * The live timeline (evaluation-timeline story 06): polling and merge, "N new" without moving
 * focus, filters as request parameters, row labelling, the separate load / empty / error states
 * and exercise isolation. The exercise scope and the HTTP client are stubbed; `USE_MOCK_DATA` is
 * off, so this is the path a real build takes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeProvider } from '@mui/material/styles'
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cobraTheme } from '@/theme/cobraTheme'
import { api } from '@/core/services/api'
import { hideChannels, resetOfferedFeatures } from '@/test/offeredFeatures'
import { page, row } from '../timeline.testKit'
import type { TimelinePage } from '../services/timelineService'
import { TIMELINE_MAX_ROWS } from '../services/timelineFeed'
import { TimelineExplorer } from './TimelineExplorer'

const scope = vi.hoisted(() => ({ exerciseId: 'ex-a' }))

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/config/offeredFeatures', async () =>
  (await import('@/test/offeredFeatures')).offeredFeaturesMock())
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: scope.exerciseId, timeZone: 'America/New_York' }),
}))
vi.mock('@/core/services/api', () => ({ api: { get: vi.fn() } }))

const get = vi.mocked(api.get)

/** What the stub server answers next; `null` fails the read. */
let answer: ((params: Record<string, unknown>) => TimelinePage | null)

function serve(next: TimelinePage) {
  answer = () => next
}

const lastParams = () => (get.mock.calls.at(-1)?.[1]?.params ?? {}) as Record<string, unknown>

beforeEach(() => {
  vi.useFakeTimers()
  resetOfferedFeatures()
  scope.exerciseId = 'ex-a'
  serve(page([row('b', 2), row('a', 1)]))
  get.mockReset()
  get.mockImplementation((_url, config) => {
    const data = answer((config?.params ?? {}) as Record<string, unknown>)
    return data ? Promise.resolve({ data }) : Promise.reject(new Error('down'))
  })
})

afterEach(() => {
  focusManager.setFocused(undefined)
  vi.useRealTimers()
})

async function advance(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
  // React Query batches its notifications on a 0 ms timer; let one scheduled at the edge run.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
}

async function renderExplorer() {
  const client = new QueryClient()
  const ui = () => (
    <QueryClientProvider client={client}>
      <ThemeProvider theme={cobraTheme}>
        <TimelineExplorer />
      </ThemeProvider>
    </QueryClientProvider>
  )
  const view = render(ui())
  await advance()
  return { rerender: () => view.rerender(ui()) }
}

const list = () => screen.getByRole('region', { name: 'Timeline events' })
const rowIds = () => within(list())
  .queryAllByTestId(/^timeline-row-/)
  .map(element => element.getAttribute('data-testid')?.replace('timeline-row-', ''))
const rowOf = (id: string) => screen.getByTestId(`timeline-row-${id}`)

describe('polling', () => {
  it('re-reads every 10 s and merges, without sending an exercise id', async () => {
    await renderExplorer()
    expect(rowIds()).toEqual(['b', 'a'])

    serve(page([row('c', 3), row('b', 2)], 'more'))
    await advance(10_000)

    expect(rowIds()).toEqual(['c', 'b', 'a'])
    expect(get).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(get.mock.calls)).not.toContain('ex-a')
    expect(screen.getByTestId('timeline-announcer')).toHaveTextContent('1 new event')
  })

  it('does not poll while the tab is hidden', async () => {
    await renderExplorer()
    focusManager.setFocused(false)
    await advance(60_000)
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('holds arrivals behind "N new" while the list has focus, without moving focus', async () => {
    await renderExplorer()
    act(() => list().focus())

    serve(page([row('d', 4), row('c', 3), row('b', 2)], 'more'))
    await advance(10_000)

    expect(rowIds()).toEqual(['b', 'a'])
    expect(document.activeElement).toBe(list())
    expect(screen.getByTestId('timeline-announcer')).toHaveTextContent('2 new events waiting')

    fireEvent.click(screen.getByRole('button', { name: '2 new' }))
    expect(rowIds()).toEqual(['d', 'c', 'b', 'a'])
    expect(document.activeElement).toBe(list())
    expect(screen.queryByRole('button', { name: /new$/ })).not.toBeInTheDocument()
  })

  it('keeps holding while focus moves between the list and "N new"', async () => {
    await renderExplorer()
    act(() => list().focus())
    serve(page([row('c', 3), row('b', 2)], 'more'))
    await advance(10_000)

    // userEvent needs real timers; no further poll is wanted here.
    vi.useRealTimers()
    const user = userEvent.setup()
    await user.tab({ shift: true })
    const button = screen.getByRole('button', { name: '1 new' })
    expect(button).toHaveFocus()
    expect(rowIds()).toEqual(['b', 'a'])

    await user.tab()
    expect(list()).toHaveFocus()
    expect(rowIds()).toEqual(['b', 'a'])

    await user.tab({ shift: true })
    await user.keyboard('{Enter}')
    expect(rowIds()).toEqual(['c', 'b', 'a'])
    expect(list()).toHaveFocus()
    expect(screen.queryByRole('button', { name: /new$/ })).not.toBeInTheDocument()
  })

  it('keeps the held rows over a gap reset until it is released', async () => {
    await renderExplorer()
    act(() => list().focus())
    serve(page([row('c', 3), row('b', 2)], 'more'))
    await advance(10_000)
    const button = screen.getByRole('button', { name: '1 new' })
    act(() => button.focus())

    serve(page([row('z', 30), row('y', 29)]))
    await advance(10_000)

    expect(rowIds()).toEqual(['b', 'a'])
    expect(button).toHaveFocus()
    expect(button).toHaveTextContent('Timeline jumped ahead — show newest')
    expect(screen.getByTestId('timeline-announcer')).toHaveTextContent('jumped ahead')

    fireEvent.click(button)
    expect(rowIds()).toEqual(['z', 'y'])
    expect(list()).toHaveFocus()
  })

  it('blocks "Load earlier" while a gap reset is waiting', async () => {
    serve(page([row('b', 2)], 'cur-1'))
    await renderExplorer()
    act(() => list().focus())
    serve(page([row('z', 30)], 'cur-9'))
    await advance(10_000)

    const earlier = screen.getByRole('button', { name: 'Load earlier' })
    expect(earlier).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(earlier)
    await advance()
    expect(get).toHaveBeenCalledTimes(2)
    expect(rowIds()).toEqual(['b'])
  })

  it('does not wipe held rows on an empty newest page', async () => {
    await renderExplorer()
    act(() => list().focus())
    serve(page([]))
    await advance(10_000)
    expect(rowIds()).toEqual(['b', 'a'])
    expect(screen.queryByRole('button', { name: /new|jumped/ })).not.toBeInTheDocument()
  })

  it('never trims a held list; the row cap applies on release', async () => {
    serve(page([row('r1', 1), row('r0', 0)], 'after-r0'))
    await renderExplorer()
    act(() => list().focus())

    // Six polls of 200, each overlapping the last by one row: 1,202 rows in all.
    for (let newest = 201; newest <= 1201; newest += 200) {
      serve(page(
        Array.from({ length: 201 }, (_, i) => row(`r${newest - i}`, newest - i)),
        `after-r${newest - 200}`,
      ))
      await advance(10_000)
    }
    expect(rowIds()).toEqual(['r1', 'r0'])

    fireEvent.click(screen.getByRole('button', { name: /new$/ }))
    await advance()
    const ids = rowIds()
    expect(ids[0]).toBe('r1201')
    expect(ids.length).toBeLessThanOrEqual(1000)
    expect(ids).not.toContain('r0')
  }, 60_000)

  it('gives up "Load earlier" rows past the ceiling on release, without re-adding them', async () => {
    const run = (newest: number, count: number) =>
      page(
        Array.from({ length: count }, (_, i) => row(`r${newest - i}`, newest - i)),
        `after-r${newest - count + 1}`,
      )
    let newestPage = run(101, 2)
    answer = params => (params.before
      ? page([row('e1', 1), row('e0', 0)], 'after-e0')
      : newestPage)
    await renderExplorer()
    act(() => list().focus())
    fireEvent.click(screen.getByRole('button', { name: 'Load earlier' }))
    await advance()
    expect(rowIds()).toEqual(['r101', 'r100', 'e1', 'e0'])

    // Each page overlaps the last by one row: 3,001 rows held, one past the ceiling.
    for (const next of [run(1100, 1000), run(2099, 1000), run(3098, 1000)]) {
      newestPage = next
      await advance(10_000)
    }
    expect(rowIds()).toEqual(['r101', 'r100', 'e1', 'e0'])

    fireEvent.click(screen.getByRole('button', { name: /new$/ }))
    await advance()
    const ids = rowIds()
    expect(ids).toHaveLength(TIMELINE_MAX_ROWS)
    expect(ids[0]).toBe('r3098')
    expect(ids.at(-1)).toBe('r2099')
    expect(ids).not.toContain('e1')
    expect(ids).not.toContain('e0')
    expect(screen.getByRole('button', { name: 'Load earlier' })).toBeInTheDocument()
  }, 60_000)

  it('holds a moved row where it was, counting it in "N new", until release', async () => {
    const moved = (minute: number) => row('content_published:x', minute, {
      kind: 'content_published',
      channel: 'news',
      wallClockTime: null,
      target: { type: 'contentItem', id: 'x' },
    })
    const timeOf = () => within(rowOf('content_published:x')).getByTestId('timeline-scenario-time')
    serve(page([row('b', 3), moved(2), row('a', 1)], 'more'))
    await renderExplorer()
    act(() => list().focus())

    serve(page([moved(9), row('b', 3), row('a', 1)], 'more'))
    await advance(10_000)

    expect(rowIds()).toEqual(['b', 'content_published:x', 'a'])
    expect(timeOf()).toHaveTextContent('10:02 AM')
    expect(screen.getByTestId('timeline-announcer')).toHaveTextContent('1 new event waiting')

    fireEvent.click(screen.getByRole('button', { name: '1 new' }))
    expect(rowIds()).toEqual(['content_published:x', 'b', 'a'])
    expect(timeOf()).toHaveTextContent('10:09 AM')
  })

  it('keeps a row the server dropped on screen until release', async () => {
    await renderExplorer()
    act(() => list().focus())
    serve(page([row('c', 3), row('a', 1)]))
    await advance(10_000)
    expect(rowIds()).toEqual(['b', 'a'])

    fireEvent.click(screen.getByRole('button', { name: '1 new' }))
    expect(rowIds()).toEqual(['c', 'a'])
  })

  it('lets arrivals in once focus leaves the button and the list', async () => {
    await renderExplorer()
    act(() => list().focus())
    serve(page([row('c', 3), row('b', 2)], 'more'))
    await advance(10_000)
    act(() => screen.getByRole('button', { name: '1 new' }).focus())
    expect(rowIds()).toEqual(['b', 'a'])

    act(() => screen.getByLabelText('Search').focus())
    expect(rowIds()).toEqual(['c', 'b', 'a'])
  })

  it('holds arrivals while the list is scrolled, leaving the scroll position', async () => {
    await renderExplorer()
    list().scrollTop = 120
    fireEvent.scroll(list())

    serve(page([row('c', 3), row('b', 2)], 'more'))
    await advance(10_000)

    expect(rowIds()).toEqual(['b', 'a'])
    expect(list().scrollTop).toBe(120)
    expect(screen.getByRole('button', { name: '1 new' })).toBeInTheDocument()

    list().scrollTop = 0
    fireEvent.scroll(list())
    expect(rowIds()).toEqual(['c', 'b', 'a'])
  })

  it('removes "Load earlier" while held when a whole page arrives', async () => {
    serve(page([row('b', 2), row('a', 1)], 'cur-1'))
    await renderExplorer()
    act(() => list().focus())
    expect(screen.getByRole('button', { name: 'Load earlier' })).toBeInTheDocument()

    serve(page([row('c', 3), row('b', 2), row('a', 1)]))
    await advance(10_000)

    expect(rowIds()).toEqual(['b', 'a'])
    expect(screen.queryByRole('button', { name: 'Load earlier' })).not.toBeInTheDocument()
  })

  it('labels the loaded original when its takedown arrives', async () => {
    serve(page([row('b', 2), row('post:p', 1, { target: { type: 'post', id: 'p' } })]))
    await renderExplorer()

    serve(page([
      row('takedown:p', 5, { kind: 'takedown', target: { type: 'post', id: 'p' } }),
      row('b', 2),
    ], 'more'))
    await advance(10_000)

    expect(within(rowOf('post:p')).getByText('TAKEN DOWN')).toBeInTheDocument()
    expect(within(rowOf('post:p')).getByText('Text of post:p')).toBeInTheDocument()
  })

  it('pages back with `before`', async () => {
    answer = params => (params.before === 'cur-1'
      ? page([row('old', 0)])
      : page([row('b', 2)], 'cur-1'))
    await renderExplorer()

    fireEvent.click(screen.getByRole('button', { name: 'Load earlier' }))
    await advance()

    expect(lastParams()).toEqual({ before: 'cur-1' })
    expect(rowIds()).toEqual(['b', 'old'])
    expect(screen.queryByRole('button', { name: 'Load earlier' })).not.toBeInTheDocument()
  })

  it('keeps focus on "Load earlier" until the last page, then moves it to the list', async () => {
    answer = params => {
      if (params.before === 'cur-1') return page([row('old', 1)], 'cur-2')
      if (params.before === 'cur-2') return page([row('oldest', 0)])
      return page([row('b', 2)], 'cur-1')
    }
    await renderExplorer()
    const button = screen.getByRole('button', { name: 'Load earlier' })
    act(() => button.focus())

    fireEvent.click(button)
    await advance()
    expect(button).toHaveFocus()

    fireEvent.click(button)
    await advance()
    expect(button).not.toBeInTheDocument()
    expect(list()).toHaveFocus()
  })
})

describe('focus when a control is removed', () => {
  it('moves to the list after Retry succeeds', async () => {
    answer = () => null
    await renderExplorer()
    const retry = screen.getByRole('button', { name: 'Retry' })
    act(() => retry.focus())
    serve(page([row('a', 1)]))
    fireEvent.click(retry)
    await advance()
    expect(retry).not.toBeInTheDocument()
    expect(list()).toHaveFocus()
  })

  it('moves to the list, still holding, when "Load earlier" goes after the last page', async () => {
    serve(page([row('b', 2)], 'cur-1'))
    await renderExplorer()
    const button = screen.getByRole('button', { name: 'Load earlier' })
    act(() => button.focus())
    answer = params => (params.before ? page([]) : page([row('b', 2)]))
    fireEvent.click(button)
    await advance()
    expect(button).not.toBeInTheDocument()
    expect(list()).toHaveFocus()

    serve(page([row('c', 3), row('b', 2)], 'more'))
    await advance(10_000)
    expect(rowIds()).toEqual(['b'])
  })
})

describe('load earlier and errors', () => {
  it('ignores a poll that Retry superseded, however late it fails', async () => {
    await renderExplorer()
    answer = () => null
    await advance(10_000)

    let fail: (error: Error) => void = () => {}
    get.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    await advance(10_000)
    const signal = get.mock.calls.at(-1)?.[1]?.signal

    serve(page([row('b', 2), row('a', 1)]))
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await advance()
    expect(signal?.aborted).toBe(true)
    await act(async () => fail(new Error('canceled')))
    await advance()

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('ignores a cancelled poll that succeeds: no merge, the failure stays', async () => {
    await renderExplorer()
    answer = () => null
    await advance(10_000)

    let late: (value: { data: TimelinePage }) => void = () => {}
    get.mockImplementationOnce(() => new Promise(resolve => { late = resolve }))
    await advance(10_000)
    const signal = get.mock.calls.at(-1)?.[1]?.signal

    // The poll Retry starts stays in flight, so only the cancelled one answers.
    get.mockImplementationOnce(() => new Promise(() => {}))
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await advance()
    expect(signal?.aborted).toBe(true)
    await act(async () => late({ data: page([row('c', 3), row('b', 2)], 'more') }))
    await advance()

    expect(rowIds()).toEqual(['b', 'a'])
    expect(screen.getByRole('alert')).toHaveTextContent('Could not refresh')
  })

  it('keeps the stale warning after a good "Load earlier", until a poll succeeds', async () => {
    serve(page([row('b', 2)], 'cur-1'))
    await renderExplorer()
    answer = params => (params.before ? page([row('old', 0)], 'cur-2') : null)
    await advance(10_000)
    expect(screen.getByRole('alert')).toHaveTextContent('Could not refresh')

    fireEvent.click(screen.getByRole('button', { name: 'Load earlier' }))
    await advance()
    expect(rowIds()).toEqual(['b', 'old'])
    expect(screen.getByRole('alert')).toHaveTextContent('Could not refresh')

    serve(page([row('b', 2)], 'cur-1'))
    await advance(10_000)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps "Load earlier" progress per filter set, with no duplicate request', async () => {
    const waiting: { resolve: (value: { data: TimelinePage }) => void }[] = []
    get.mockImplementation((_url, config) => {
      if ((config?.params as Record<string, unknown> | undefined)?.before !== undefined) {
        return new Promise(resolve => { waiting.push({ resolve }) })
      }
      return Promise.resolve({ data: page([row('b', 2)], 'cur-1') })
    })
    await renderExplorer()
    fireEvent.click(screen.getByRole('button', { name: 'Load earlier' }))

    fireEvent.click(screen.getByRole('button', { name: 'SOCIAL' }))
    await advance()
    fireEvent.click(screen.getByRole('button', { name: 'Load earlier' }))
    await advance()
    expect(waiting).toHaveLength(2)

    // Filter A settles: B is still loading, and a second click asks for nothing.
    await act(async () => waiting[0]?.resolve({ data: page([row('a-old', 0)]) }))
    await advance()
    const loading = screen.getByRole('button', { name: 'Loading…' })
    fireEvent.click(loading)
    await advance()
    expect(waiting).toHaveLength(2)
    expect(rowIds()).toEqual(['b'])
  })
})

describe('exercise isolation (XC-001)', () => {
  it('keeps no row, filter or held arrival of the previous exercise after a scope change', async () => {
    const view = await renderExplorer()
    fireEvent.click(screen.getByRole('button', { name: 'SOCIAL' }))
    await advance()
    act(() => list().focus())

    let release: (value: { data: TimelinePage }) => void = () => {}
    get.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    scope.exerciseId = 'ex-b'
    view.rerender()

    // Before the new exercise has answered: nothing of the old one is on screen.
    expect(rowIds()).toEqual([])
    expect(screen.getByRole('button', { name: 'SOCIAL' })).toHaveAttribute('aria-pressed', 'false')

    await act(async () => release({ data: page([row('other', 1)]) }))
    await advance()
    expect(rowIds()).toEqual(['other'])
  })
})

describe('filters', () => {
  it('sends channel, origin, range and search to the server, repeatable', async () => {
    await renderExplorer()
    expect(lastParams()).toEqual({})

    fireEvent.click(screen.getByRole('button', { name: 'SOCIAL' }))
    fireEvent.click(screen.getByRole('button', { name: 'NEWS' }))
    fireEvent.click(screen.getByRole('button', { name: 'INJECT' }))
    fireEvent.change(screen.getByLabelText('From (scenario)'), {
      target: { value: '2031-03-05T10:00' },
    })
    fireEvent.change(screen.getByLabelText('To (scenario)'), {
      target: { value: '2031-03-05T11:00' },
    })
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: ' reyes ' } })
    await advance(300)

    // America/New_York is UTC-5 on 5 March 2031; the To minute is included.
    expect(lastParams()).toEqual({
      channel: ['social', 'news'],
      origin: ['inject'],
      from: '2031-03-05T15:00:00.000Z',
      to: '2031-03-05T16:00:59.999Z',
      q: 'reyes',
    })
    expect(get.mock.calls.at(-1)?.[1]?.paramsSerializer).toEqual({ indexes: null })
  })

  it('debounces the range', async () => {
    await renderExplorer()
    fireEvent.change(screen.getByLabelText('From (scenario)'), {
      target: { value: '2031-03-05T10:00' },
    })
    await advance(200)
    fireEvent.change(screen.getByLabelText('From (scenario)'), {
      target: { value: '2031-03-05T10:30' },
    })
    await advance(200)
    expect(get).toHaveBeenCalledTimes(1)
    await advance(100)
    expect(get).toHaveBeenCalledTimes(2)
    expect(lastParams()).toEqual({ from: '2031-03-05T15:30:00.000Z' })
  })

  it('asks "All" for the offered channels only while one is hidden', async () => {
    hideChannels('press')
    await renderExplorer()
    expect(lastParams()).toEqual({ channel: ['social', 'news', 'weather', 'system'] })

    fireEvent.click(screen.getByRole('button', { name: 'NEWS' }))
    await advance()
    expect(lastParams()).toEqual({ channel: ['news'] })

    fireEvent.click(screen.getByRole('button', { name: 'NEWS' }))
    await advance()
    expect(lastParams()).toEqual({ channel: ['social', 'news', 'weather', 'system'] })
  })

  it('does not send a reversed range, and says so', async () => {
    await renderExplorer()
    fireEvent.change(screen.getByLabelText('From (scenario)'), {
      target: { value: '2031-03-05T11:00' },
    })
    fireEvent.change(screen.getByLabelText('To (scenario)'), {
      target: { value: '2031-03-05T10:00' },
    })
    await advance(300)
    expect(lastParams()).toEqual({})
    expect(screen.getByText('To is before From: range not applied')).toBeInTheDocument()
  })

  it('caps the search at the server limit', async () => {
    await renderExplorer()
    expect(screen.getByLabelText('Search')).toHaveAttribute('maxlength', '100')
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'a'.repeat(140) } })
    await advance(300)
    expect(lastParams()).toEqual({ q: 'a'.repeat(100) })
  })

  it('offers inject rows under SYSTEM / INJECTS', async () => {
    await renderExplorer()
    fireEvent.click(screen.getByRole('button', { name: 'SYSTEM / INJECTS' }))
    await advance()
    expect(lastParams()).toEqual({ channel: ['system'] })
  })

  it('debounces the search', async () => {
    await renderExplorer()
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'fl' } })
    await advance(200)
    expect(get).toHaveBeenCalledTimes(1)
    await advance(100)
    expect(lastParams()).toEqual({ q: 'fl' })
  })

  it('hides noise by default; choosing NOISE turns the toggle on', async () => {
    await renderExplorer()
    const toggle = screen.getByRole('switch', { name: 'Show noise' })
    expect(toggle).not.toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: 'NOISE' }))
    await advance()
    expect(toggle).toBeChecked()
    expect(lastParams()).toEqual({ origin: ['noise'], includeNoise: true })

    fireEvent.click(toggle)
    await advance()
    expect(lastParams()).toEqual({})
  })

  it('never offers a hidden channel, and has no STORYLINE or View in situ', async () => {
    hideChannels('press', 'weather')
    await renderExplorer()
    const channels = within(screen.getByRole('group', { name: 'CHANNEL' }))
    expect(channels.getAllByRole('button').map(b => b.textContent))
      .toEqual(['All', 'SOCIAL', 'NEWS', 'SYSTEM / INJECTS'])
    expect(screen.queryByRole('group', { name: 'STORYLINE' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /view in situ|bookmark/i })).not.toBeInTheDocument()
  })
})

describe('rows', () => {
  it('leads with scenario time in the exercise zone; wall time is second and labelled', async () => {
    await renderExplorer()
    const scenario = within(rowOf('b')).getByTestId('timeline-scenario-time')
    expect(scenario).toHaveTextContent('Mar 5, 2031, 10:02 AM')
    expect(scenario).not.toHaveTextContent('2026')
    const wall = within(rowOf('b')).getByTestId('timeline-wall-time')
    expect(wall).toHaveTextContent(/^Wall .*2026/)
    expect(scenario.compareDocumentPosition(wall) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('labels PRE-START, SETUP, TAKEN DOWN, RETRACTED and EDITED with word and icon', async () => {
    const flags = row('x', 0).flags
    serve(page([
      row('pre', 5, { flags: { ...flags, preStart: true }, wallClockTime: null }),
      row('setup', 4, { flags: { ...flags, setup: true } }),
      row('down', 3, { flags: { ...flags, takenDown: true, edited: true } }),
      row('gone', 2, { kind: 'content_published', flags: { ...flags, retracted: true } }),
    ]))
    await renderExplorer()

    for (const [id, word] of [
      ['pre', 'PRE-START'], ['setup', 'SETUP'], ['down', 'TAKEN DOWN'],
      ['down', 'EDITED'], ['gone', 'RETRACTED'],
    ]) {
      const label = within(rowOf(id ?? '')).getByText(word ?? '')
      expect(label.parentElement?.querySelector('svg')).not.toBeNull()
    }
    expect(within(rowOf('pre')).queryByTestId('timeline-wall-time')).not.toBeInTheDocument()
    // Sighted keyboard users get the short form: no hover, not visually hidden.
    for (const [id, note] of [
      ['pre', 'time shown is not exercise time'],
      ['setup', 'authored as setup history'],
      ['down', "removed from participants' view"],
      ['gone', 'withdrawn after publication'],
    ]) {
      const shown = within(rowOf(id ?? '')).getByText(`· ${note}`)
      expect(shown).toBeVisible()
      for (let el: Element | null = shown; el; el = el.parentElement) {
        expect(getComputedStyle(el).position).not.toBe('absolute')
      }
    }
    // The hints are in the text, not only behind hover.
    expect(rowOf('pre')).toHaveTextContent('the time shown is not exercise time')
    expect(rowOf('gone')).toHaveTextContent('Retracted; original text shown')
  })

  it('renders text as text, never as HTML, with handle, origin and acting human', async () => {
    serve(page([row('h', 1, {
      text: '<img src=x onerror=alert(1)><b>bold</b>',
      personaHandle: 'FulcoEM',
      actingHumanName: 'D. Reyes',
      origin: 'persona',
      mediaCount: 2,
    })]))
    await renderExplorer()
    const item = rowOf('h')
    expect(within(item).getByText('<img src=x onerror=alert(1)><b>bold</b>')).toBeInTheDocument()
    expect(item.querySelector('img, b')).toBeNull()
    expect(within(item).getByText('@FulcoEM')).toBeInTheDocument()
    expect(within(item).getByText('D. Reyes')).toBeInTheDocument()
    expect(within(item).getByText('PERSONA')).toBeInTheDocument()
    expect(within(item).getByText(/2 attachments/)).toBeInTheDocument()
  })
})

describe('server row shapes', () => {
  it('names an unresolved actor, and shows no attachment line for a null media count', async () => {
    serve(page([
      row('p', 3, { actorName: null, mediaCount: null }),
      row('c', 2, { kind: 'content_published', channel: 'news', actorName: null, mediaCount: null }),
    ]))
    await renderExplorer()
    expect(within(rowOf('p')).getByText('Unknown account')).toBeInTheDocument()
    expect(within(rowOf('c')).getByText('Unknown outlet')).toBeInTheDocument()
    expect(screen.queryByText(/attachment/)).not.toBeInTheDocument()
  })

  it('renders an inject row on the system channel as text', async () => {
    serve(page([row('inject_fired:i', 2, {
      kind: 'inject_fired',
      channel: 'system',
      origin: 'inject',
      actorName: 'Inject 041',
      mediaCount: null,
      target: { type: 'injectItem', id: 'i' },
    })]))
    await renderExplorer()
    const item = rowOf('inject_fired:i')
    for (const word of ['SYSTEM', 'INJECT FIRED', 'INJECT', 'Inject 041']) {
      expect(within(item).getByText(word)).toBeInTheDocument()
    }
  })
})

describe('states', () => {
  it('shows loading, then an empty exercise, then nothing-matches under a filter', async () => {
    let release: (value: { data: TimelinePage }) => void = () => {}
    get.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    await renderExplorer()
    expect(screen.getByText('Loading the timeline…')).toBeInTheDocument()

    serve(page([]))
    await act(async () => release({ data: page([]) }))
    await advance()
    expect(screen.getByText('No events to show yet (noise hidden).')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('switch', { name: 'Show noise' }))
    await advance()
    expect(screen.getByText('No events in this exercise yet.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'SOCIAL' }))
    await advance()
    expect(screen.getByText('No events match these filters.')).toBeInTheDocument()
  })

  it('says when channels are left out of an empty list', async () => {
    hideChannels('press')
    serve(page([]))
    await renderExplorer()
    expect(screen.getByText('No events to show yet (noise hidden, some channels not offered).'))
      .toBeInTheDocument()
  })

  it('a failed first read offers Retry and never reads as "no events"', async () => {
    answer = () => null
    await renderExplorer()
    expect(screen.getByRole('alert')).toHaveTextContent('Could not read the timeline.')
    expect(screen.queryByText(/No events/)).not.toBeInTheDocument()

    await advance(10_000)
    expect(screen.getByRole('alert')).toBeInTheDocument()

    serve(page([row('a', 1)]))
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await advance()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(rowIds()).toEqual(['a'])
  })

  it('a failed refresh keeps the rows already loaded', async () => {
    await renderExplorer()
    answer = () => null
    await advance(10_000)
    expect(screen.getByRole('alert')).toHaveTextContent('Could not refresh')
    expect(rowIds()).toEqual(['b', 'a'])
  })

  it('a 200 that is not a timeline page is a failure, not an empty exercise', async () => {
    get.mockResolvedValueOnce({ data: '<!doctype html>' })
    await renderExplorer()
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText(/No events/)).not.toBeInTheDocument()
  })
})

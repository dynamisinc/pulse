/**
 * The home and section pages on the recovery path after a stream gap: resync read fails -> retry
 * -> success. The arrivals baseline must be taken again from the recovered list, so the returning
 * rows are SHOWN, never held back as "new stories" over an empty page. Real `NewsChannel`, hooks
 * and cache under `<StrictMode>`; only the transport and the hub are faked.
 */
import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HubConnectionState } from '@/core/realtime/connection'
import { installScenarioClock } from './article/articleTestSetup'
import './index'
import {
  NEWSLINE,
  articleFor,
  installWorld,
  newStream,
  renderNews,
  summaryOf,
  world,
} from './newsMountTestUtils'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

installScenarioClock()
/** The reader is scrolled away from the top, where `OutletHome` holds arrivals back. */
const scrollTo = (y: number) =>
  Object.defineProperty(window, 'scrollY', { configurable: true, value: y })
afterEach(() => {
  // A test that fails mid-way must not leave fake timers behind for the next one.
  vi.useRealTimers()
  scrollTo(0)
  vi.restoreAllMocks()
})

const CATEGORY = NEWSLINE.categories[0] as string
const rows = [
  summaryOf(articleFor(NEWSLINE, 'story-a', { category: CATEGORY })),
  summaryOf(articleFor(NEWSLINE, 'story-b', { category: CATEGORY })),
]

describe.each([
  ['the outlet home', '/news/newsline-7'],
  ['a section page', `/news/newsline-7/section/${encodeURIComponent(CATEGORY)}`],
])('%s: fail -> retry -> success', (_name, path) => {
  it('shows the recovered rows and no "new stories"', async () => {
    const w = world({ lists: { 'newsline-7': rows } })
    installWorld(w)
    const { connection, options } = newStream()
    scrollTo(600)
    renderNews(path, { options, strict: true })
    await screen.findAllByText('Headline of story-b')
    w.lists['newsline-7'] = 'error'
    await act(async () => {
      connection.setState(HubConnectionState.Reconnecting)
      connection.setState(HubConnectionState.Connected)
    })
    const retry = await screen.findByRole('button', { name: /try again/i })
    expect(screen.queryAllByText('Headline of story-a')).toEqual([])
    w.lists['newsline-7'] = rows
    await userEvent.click(retry)
    expect(await screen.findAllByText('Headline of story-a')).not.toHaveLength(0)
    expect(screen.getAllByText('Headline of story-b')).not.toHaveLength(0)
    expect(screen.queryByRole('button', { name: /new stor/i })).toBeNull()
  })
})

describe('the outlet home: automatic retries after a failed resync', () => {
  it('keeps the error and its retry button through them, then recovers', async () => {
    const w = world({ lists: { 'newsline-7': rows } })
    const calls = installWorld(w)
    const reads = () => calls.filter(c => c.url === '/channels/news/content').length
    const { connection, options } = newStream()
    renderNews('/news/newsline-7', { options, strict: true })
    await screen.findAllByText('Headline of story-b')
    w.lists['newsline-7'] = 'error'
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await act(async () => {
      connection.setState(HubConnectionState.Reconnecting)
      connection.setState(HubConnectionState.Connected)
    })
    const retry = await screen.findByRole('button', { name: /try again/i })
    for (const delay of [2_000, 5_000]) {
      const before = reads()
      await act(async () => { await vi.advanceTimersByTimeAsync(delay + 500) })
      expect(reads()).toBeGreaterThan(before)
      // The very same button: the page never left its error state.
      expect(screen.getByRole('button', { name: /try again/i })).toBe(retry)
    }
    w.lists['newsline-7'] = rows
    await act(async () => { await vi.advanceTimersByTimeAsync(15_500) })
    expect(await screen.findAllByText('Headline of story-a')).not.toHaveLength(0)
    vi.useRealTimers()
  }, 20_000)
})

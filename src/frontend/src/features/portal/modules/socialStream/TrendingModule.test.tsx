/**
 * Story 10 (#774) "Trending": top five text chips linking into Pulse, hidden with no
 * topics or with Social disabled (conflict C-3), and calm under burst.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seriousAxeViolations } from '@/features/channels/primitives/primitivesTestUtils'
import { renderPortalSubset } from '@/features/portal/layout/testing'
import { portalModuleRegistry } from '@/features/portal/layout'
import { Providers, type Click } from './testUtils'

const fakes = vi.hoisted(() => ({ trending: vi.fn() }))

vi.mock('@/features/social', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/social')>()),
  useTrending: fakes.trending,
}))

const { TrendingModule } = await import('./TrendingModule')
const { socialStreamRegistration, trendingRegistration } = await import('./register')

const topic = (tag: string) => ({
  tag: tag.toLowerCase(), display: `#${tag}`, category: 'Trending', postCount: 3,
})
let answer: unknown
const give = (tags: string[], loading = false, failed = false) => {
  answer = { topics: tags.map(topic), loading, failed }
}

beforeEach(() => {
  vi.useFakeTimers()
  fakes.trending.mockImplementation(() => answer)
})
afterEach(() => vi.useRealTimers())

const clicks: Click[] = []
function ui() {
  return (
    <Providers clicks={clicks}>
      <TrendingModule moduleId="trending" region="rail" trackClick={() => {}} />
    </Providers>
  )
}
/** Renders and lets the exercise context resolve. */
async function mount() {
  const view = render(ui())
  await act(() => vi.advanceTimersByTimeAsync(500))
  return view
}
const chips = () => within(screen.getByRole('list')).queryAllByRole('link').map(a => a.textContent)

describe('Trending', () => {
  it('lists five text chips that open the topic in Pulse', async () => {
    clicks.length = 0
    give(['Water', 'Zone2', 'BoilNotice', 'Fairhaven', 'Millbrook'])
    await mount()
    expect(fakes.trending).toHaveBeenCalledWith(5)
    expect(chips()).toEqual(['#Water', '#Zone2', '#BoilNotice', '#Fairhaven', '#Millbrook'])
    const first = screen.getByRole('link', { name: '#Water' })
    expect(first).toHaveAttribute('href', '/hashtag/water')
    fireEvent.click(first)
    expect(screen.getByTestId('where').textContent).toBe('/hashtag/water')
    expect(clicks).toEqual([{ moduleId: 'trending', contentId: undefined }])
  })

  it.each([
    ['no topics', () => give([])],
    ['a failed read', () => give([], false, true)],
  ])('renders nothing with %s', async (_name, set) => {
    set()
    await mount()
    expect(screen.queryByRole('heading')).toBeNull()
  })

  it('re-orders at most once per 4 s, and not under focus', async () => {
    give(['A', 'B'])
    const view = await mount()
    give(['B', 'A'])
    view.rerender(ui())
    expect(chips()).toEqual(['#A', '#B'])
    act(() => { vi.advanceTimersByTime(4_000) })
    expect(chips()).toEqual(['#B', '#A'])

    act(() => screen.getByRole('link', { name: '#B' }).focus())
    give(['A', 'B'])
    view.rerender(ui())
    act(() => { vi.advanceTimersByTime(20_000) })
    expect(chips()).toEqual(['#B', '#A'])
  })

  it('is axe clean', async () => {
    give(['Water', 'Zone2'])
    const { container } = await mount()
    vi.useRealTimers()
    expect(await seriousAxeViolations(container)).toEqual([])
  })
})

describe('registration (PC-1 / PC-5)', () => {
  it('registers both modules on the social channel, in the rail', () => {
    expect(portalModuleRegistry.get('socialStream')).toBe(socialStreamRegistration)
    expect(portalModuleRegistry.get('trending')).toBe(trendingRegistration)
    for (const registration of [socialStreamRegistration, trendingRegistration]) {
      expect(registration).toMatchObject({ channelId: 'social', region: 'rail' })
    }
  })

  it('both are dropped when Social is disabled (conflict C-3)', () => {
    renderPortalSubset(['socialStream', 'trending', 'weather'], {
      registrations: [socialStreamRegistration, trendingRegistration],
      enabledChannels: ['weather'],
    })
    expect(screen.queryByRole('heading', { name: /pulse|trending/i })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Weather' })).toBeInTheDocument()
  })
})

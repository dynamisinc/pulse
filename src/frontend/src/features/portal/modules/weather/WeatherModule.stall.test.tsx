/**
 * Story 12 (#776): the stall timer against a settle it races. The tile is replaced by a stand-in
 * so the test can report statuses and fire the timer inside one React batch.
 */
import { act, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WeatherWidgetTileProps } from '@/features/weather'
import { WeatherModule, WEATHER_MODULE_STALL_MS } from './WeatherModule'

const tile = vi.hoisted(() => ({
  report: undefined as WeatherWidgetTileProps['onStatus'],
}))

vi.mock('@/features/weather', () => ({
  WeatherWidgetTile: ({ onStatus }: WeatherWidgetTileProps) => {
    tile.report = onStatus
    return null
  },
  weatherZonePath: (slug: string) => `/weather/zones/${slug}`,
}))

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const module = () => screen.queryByRole('region', { name: 'Weather' })
const report = (status: 'loading' | 'ready') => act(() => {
  tile.report?.(status, status === 'ready' ? 'north' : undefined)
})

/** Ready, then re-reading; returns the armed stall callback. */
function rereading(): () => void {
  render(
    <MemoryRouter>
      <WeatherModule moduleId="weather" region="rail" trackClick={() => {}} />
    </MemoryRouter>,
  )
  report('ready')
  const set = vi.spyOn(globalThis, 'setTimeout')
  report('loading')
  const armed = set.mock.calls.find(call => call[1] === WEATHER_MODULE_STALL_MS)?.[0]
  if (typeof armed !== 'function') throw new Error('no stall timer armed')
  return armed as () => void
}

describe('a stall timer that fires as the read settles', () => {
  it('leaves the ready module visible', async () => {
    const fire = rereading()
    act(() => {
      tile.report?.('ready', 'north')
      fire()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(module()).toBeVisible()
    expect(module()).toHaveAttribute('data-status', 'ready')
  })

  it('does not hide the next re-read early', () => {
    const fire = rereading()
    act(() => {
      tile.report?.('ready', 'north')
      fire()
    })
    report('loading')
    expect(module()).toBeVisible()
  })
})

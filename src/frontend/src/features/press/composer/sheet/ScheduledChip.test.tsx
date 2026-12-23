/** The shared amber chip: clock icon + text, a countdown against the SCENARIO clock (COR-053). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { pinScenarioClock, resetExerciseClock } from '@/features/channels/primitives/primitivesTestUtils'
import { setExerciseClock } from '@/core/clock'
import { formatCountdown } from './countdown'
import { ScheduledChip } from './ScheduledChip'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

beforeEach(() => {
  pinScenarioClock('2026-12-02T16:05:00Z')
  // The wall clock is far away from the scenario: the chip must not read it.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.parse('2031-01-01T00:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
  resetExerciseClock()
})

describe('formatCountdown', () => {
  it.each([
    [-5_000, 'now'],
    [30_000, 'in under a minute'],
    [19 * 60_000 + 30_000, 'in 19m'],
    [65 * 60_000, 'in 1h 5m'],
    [2 * 3_600_000, 'in 2h'],
    [27 * 3_600_000, 'in 1d 3h'],
  ])('%i ms -> %s', (ms, text) => {
    expect(formatCountdown(ms)).toBe(text)
  })
})

describe('ScheduledChip', () => {
  it('says Scheduled with the countdown and the scenario clock time, with an icon', () => {
    const { container } = render(<ScheduledChip scheduledScenarioTime="2026-12-02T16:24:00Z" />)
    const chip = screen.getByTestId('scheduled-chip')
    expect(chip.textContent).toBe('Scheduled \u2014 releases in 19m\u00b7 11:24 AM')
    expect(container.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
  })

  it('counts down against the scenario clock as it moves (never the wall clock)', () => {
    let epoch = Date.parse('2026-12-02T16:05:00Z')
    setExerciseClock({ scenarioNow: () => new Date(epoch) })
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    render(<ScheduledChip scheduledScenarioTime="2026-12-02T16:24:00Z" />)
    expect(screen.getByTestId('scheduled-chip').textContent).toMatch(/in 19m/)
    epoch += 10 * 60_000
    act(() => { vi.advanceTimersByTime(15_000) })
    expect(screen.getByTestId('scheduled-chip').textContent).toMatch(/in 9m/)
  })

  it('renders plain "Scheduled" for an unparseable time', () => {
    render(<ScheduledChip scheduledScenarioTime="not-a-time" />)
    expect(screen.getByTestId('scheduled-chip').textContent).toBe('Scheduled')
  })
})

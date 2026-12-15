/**
 * Weather story 08 (#759): accessibility (NFR-001) and page-view telemetry (F15). axe reports no
 * serious / critical violation at a 320 px and a 1280 px container (jsdom does no layout, so
 * contrast and the 900 px two-column switch are pinned from the stylesheets instead), landmarks
 * and heading order are right, severity is never colour-only, and the page emits exactly one
 * `article_view` with `payload.kind: forecast` per session and forecast.
 */
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { useOptionalSession } from '@/core/auth/session'
import { useOptionalExerciseContext } from '@/core/exerciseContext'
import { getEmittedTelemetryEvents, resetTelemetryBuffer } from '@/core/telemetry'
import { resetContentViewTelemetry } from '@/features/channels/data/useContentViewTelemetry'
import {
  pinScenarioClock,
  resetExerciseClock,
  seriousAxeViolations,
} from '@/features/channels/primitives/primitivesTestUtils'
import { WEATHER_SITE_FIXTURE, WEATHER_SITE_EMPTY_ZONE_FIXTURE } from '@/features/weather/contract'
import { readSrcFile } from '@/test/readSource'
import { WeatherHomePage } from './WeatherHomePage'

vi.mock('@/core/auth/session', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/auth/session')>()
  return { ...actual, useOptionalSession: vi.fn() }
})
vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return {
    ...actual,
    useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/Chicago' }),
    useOptionalExerciseContext: vi.fn(),
  }
})
vi.mock('@/features/participant-shell/components/OverlayLayer', () => ({
  useOverlayState: () => ({ state: 'none' }),
}))

beforeEach(() => {
  pinScenarioClock('2026-12-02T14:40:00Z')
  ;(useOptionalSession as Mock).mockReturnValue({ accountId: 'acct-1', isReadOnly: false })
  ;(useOptionalExerciseContext as Mock).mockReturnValue({ exerciseId: 'ex-1', timeZone: 'America/Chicago' })
  resetTelemetryBuffer()
  resetContentViewTelemetry()
})
afterEach(() => {
  resetExerciseClock()
})

function page(site = WEATHER_SITE_FIXTURE, width = '1280px') {
  return (
    <MemoryRouter>
      <main style={{ width }}>
        <WeatherHomePage site={site} onSelectZone={() => undefined} />
      </main>
    </MemoryRouter>
  )
}

describe('AC Accessibility and look', () => {
  it.each([['320px'], ['1280px']])('has no serious axe violation at %s', async width => {
    const { container } = render(page(WEATHER_SITE_FIXTURE, width))
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('has no serious axe violation in the empty states', async () => {
    const { container } = render(page({ ...WEATHER_SITE_EMPTY_ZONE_FIXTURE, conditions: null }))
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('has one h1, then h2 panels, then h3 / h4 inside them (no skipped level)', () => {
    render(page())
    const levels = screen.getAllByRole('heading').map(h => Number(h.tagName.slice(1)))
    expect(levels.filter(level => level === 1)).toHaveLength(1)
    expect(levels[0]).toBe(1)
    for (let i = 1; i < levels.length; i += 1) {
      expect((levels[i] as number) - (levels[i - 1] as number)).toBeLessThanOrEqual(1)
    }
    for (const name of [/Active alerts for/, /Current conditions for/, /Forecast for/]) {
      expect(screen.getByRole('region', { name })).toBeInTheDocument()
    }
  })

  it('never carries severity or state by colour alone: every alert has a word and an icon', () => {
    render(page())
    for (const row of screen.getAllByTestId('weather-alert')) {
      const chip = within(row).getByTestId('weather-severity-chip')
      expect(chip.textContent).toMatch(/WARNING|WATCH|ADVISORY/)
      expect(chip.querySelector('svg')).not.toBeNull()
      const state = within(row).getByTestId('weather-alert-state')
      expect(state.textContent?.length).toBeGreaterThan(0)
      expect(state.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    }
  })

  it('puts the alerts rail first and left from 900 px (the product-owner decision)', () => {
    const layout = readSrcFile('features/weather/layout/layout.module.css')
    expect(layout).toMatch(/@media \(min-width: 900px\)[\s\S]*grid-template-columns: minmax\(0, 1fr\) minmax\(0, 2fr\)/)
    expect(layout).not.toMatch(/(^|[\s;{])order:\s*-?\d/)
  })

  it('has visible focus on the select and the links, and 44 px on the select', () => {
    const css = readSrcFile('features/weather/components/site/site.module.css')
    expect(css).toMatch(/\.zoneSelect:focus-visible,[\s\S]*\.link:focus-visible\s*\{[^}]*outline:\s*3px/)
    expect(css).toMatch(/\.zoneSelect\s*\{[^}]*min-height:\s*44px/)
  })
})

describe('AC Page-view telemetry (F15)', () => {
  const views = () => getEmittedTelemetryEvents().filter(event => event.eventType === 'article_view')

  it('emits one article_view with payload.kind forecast, once per session and forecast', () => {
    const { unmount } = render(page())
    expect(views()).toHaveLength(1)
    const view = views()[0]
    expect(view?.channel).toBe('weather')
    expect(view?.payload).toMatchObject({ kind: 'forecast' })
    expect(view?.target).toEqual({
      entityType: 'content_item',
      entityId: WEATHER_SITE_FIXTURE.forecast?.permalink,
    })
    unmount()
    render(page())
    expect(views()).toHaveLength(1)
  })

  it('emits nothing for a zone with no forecast', () => {
    render(page(WEATHER_SITE_EMPTY_ZONE_FIXTURE))
    expect(views()).toHaveLength(0)
  })
})

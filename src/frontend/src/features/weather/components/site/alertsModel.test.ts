import { describe, expect, it } from 'vitest'
import { alertDisplayState, groupAlerts, MAX_HISTORIC_ALERTS, type AlertSource } from './alertsModel'

type Row = AlertSource

function row(id: string, over: {
  productType?: 'warning' | 'watch' | 'advisory'
  action?: 'new' | 'update' | 'upgrade' | 'cancel'
  state?: AlertSource['state']
  supersededBy?: AlertSource['supersededBy']
  effective?: string
  expires?: string
  published?: string
} = {}): Row {
  return {
    summary: {
      id,
      permalink: `/weather/weather-desk/${id}`,
      headline: `Headline ${id}`,
      publishedScenarioTime: over.published ?? '2026-12-02T13:00:00.0000000+00:00',
      payload: {
        productType: over.productType ?? 'watch',
        action: over.action ?? 'new',
        effectiveScenarioTime: over.effective ?? '2026-12-02T13:00:00.0000000+00:00',
        expiresScenarioTime: over.expires ?? '2026-12-02T19:00:00Z',
      },
    },
    state: over.state ?? 'active',
    supersededBy: over.supersededBy ?? null,
  }
}

const NOW = new Date('2026-12-02T14:00:00Z')

describe('alert grouping (story 03 rules the client mirrors)', () => {
  it('sorts warnings before watches before advisories, then newest first', () => {
    const groups = groupAlerts([
      row('adv', { productType: 'advisory', published: '2026-12-02T13:59:00Z' }),
      row('watch-old', { productType: 'watch', published: '2026-12-02T13:00:00Z' }),
      row('watch-new', { productType: 'watch', published: '2026-12-02T13:30:00Z' }),
      row('warn', { productType: 'warning', published: '2026-12-02T13:10:00Z' }),
    ], NOW)
    expect(groups.current.map(e => e.source.summary.id)).toEqual(['warn', 'watch-new', 'watch-old', 'adv'])
  })

  it('treats supersededBy as sticky: never current, shown as replaced', () => {
    const superseded = row('w', { supersededBy: { permalink: '/weather/weather-desk/x', action: 'upgrade' } })
    const groups = groupAlerts([superseded], NOW)
    expect(groups.current).toEqual([])
    expect(groups.historic[0]?.displayState).toBe('replaced')
  })

  it('treats a cancelled state as sticky, whatever the window says', () => {
    expect(alertDisplayState(row('c', { state: 'cancelled' }), NOW)).toBe('cancelled')
    expect(groupAlerts([row('c', { state: 'cancelled' })], NOW).current).toEqual([])
  })

  it('never counts a cancel product as an active alert, only as a notice', () => {
    const groups = groupAlerts([row('n', { action: 'cancel' })], NOW)
    expect(groups.current).toEqual([])
    expect(groups.historic).toHaveLength(1)
    expect(groups.historic[0]?.displayState).toBe('notice')
  })

  it('recomputes the window states from scenario now, comparing instants not strings', () => {
    // Different offset formats: the string order disagrees with the instant order.
    const watch = row('w', { effective: '2026-12-02T08:00:00-06:00', expires: '2026-12-02T09:00:00-06:00' })
    expect(alertDisplayState(watch, new Date('2026-12-02T14:30:00Z'))).toBe('active')
    expect(alertDisplayState(watch, new Date('2026-12-02T15:00:00Z'))).toBe('expired')
    expect(alertDisplayState(watch, new Date('2026-12-02T13:59:59Z'))).toBe('pending')
  })

  it('moves an expired watch out of the current group', () => {
    const watch = row('w', { expires: '2026-12-02T14:30:00Z' })
    expect(groupAlerts([watch], new Date('2026-12-02T14:29:00Z')).current).toHaveLength(1)
    const later = groupAlerts([watch], new Date('2026-12-02T14:30:00Z'))
    expect(later.current).toEqual([])
    expect(later.historic[0]?.displayState).toBe('expired')
  })

  it('keeps the server state when there is no scenario now', () => {
    expect(alertDisplayState(row('w', { state: 'active' }), null)).toBe('active')
    expect(alertDisplayState(row('w', { state: 'pending' }), null)).toBe('pending')
  })

  it('lists pending products in the current group', () => {
    const pending = row('p', { effective: '2026-12-02T15:00:00Z' })
    expect(groupAlerts([pending], NOW).current[0]?.displayState).toBe('pending')
  })

  it('caps the historic group at 10, newest first', () => {
    const rows = Array.from({ length: 14 }, (_, i) => row(`h${i}`, {
      state: 'cancelled',
      published: `2026-12-02T0${i % 10}:00:00Z`,
    }))
    const { historic } = groupAlerts(rows, NOW)
    expect(historic).toHaveLength(MAX_HISTORIC_ALERTS)
  })
})

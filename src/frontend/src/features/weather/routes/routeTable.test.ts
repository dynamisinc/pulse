/** weather story 06 AC "Registration": the route table (FC-4). */
import { describe, expect, it } from 'vitest'
import { matchWeatherRoute } from './routeTable'
import { weatherZonePath } from './paths'

describe('matchWeatherRoute', () => {
  it.each([
    ['/weather', { kind: 'site' }],
    ['/weather/', { kind: 'site' }],
    ['/weather/zones/north-county', { kind: 'zone', zoneSlug: 'north-county' }],
    ['/weather/weather-desk', { kind: 'outletHome', outletSlug: 'weather-desk' }],
    // A bare `zones` is an outlet-home candidate; the frame rejects it (not a real outlet).
    ['/weather/zones', { kind: 'outletHome', outletSlug: 'zones' }],
    ['/weather/weather-desk/flash-flood-warning', {
      kind: 'product', outletSlug: 'weather-desk', contentSlug: 'flash-flood-warning',
    }],
    ['/weather/zones/a%20b', { kind: 'zone', zoneSlug: 'a b' }],
  ])('%s', (path, expected) => {
    expect(matchWeatherRoute(path)).toEqual(expected)
  })

  it.each([
    '/weather/a/b/c',
    '/weather/zones/x/y',
    '/news/weather-desk',
    '/',
  ])('%s is unknown', path => {
    expect(matchWeatherRoute(path)).toEqual({ kind: 'unknown' })
  })

  it('builds a zone path that round-trips', () => {
    expect(matchWeatherRoute(weatherZonePath('a b/c'))).toEqual({ kind: 'zone', zoneSlug: 'a b/c' })
  })
})

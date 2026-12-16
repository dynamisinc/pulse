/**
 * Weather story 09 (#760): mock mode. Every product permalink and the forecast permalink the site
 * fixtures link to must resolve through the channels mock adapter (the same path `useContentItem`
 * takes), pass the story 01 guards, and agree with the site rows (id, headline, payload), so the
 * site, the alert links and the permalink page never disagree. The registration is permalink-only:
 * the foundation's lists and alerts are unchanged.
 */
import { describe, expect, it } from 'vitest'
import type { InternalAxiosRequestConfig } from 'axios'
import { channelsMockAdapter } from '@/features/channels/mocks'
import { isChannelContentReadDto } from '@/features/channels/contract'
import { isForecastDto, isWeatherProductDto } from '../contract/guards'
import { WEATHER_SITE_FIXTURE } from '../contract/site.fixtures'
import { WEATHER_MOCK_PERMALINK_CONTENT } from './weatherContentMock'

async function read(url: string) {
  return channelsMockAdapter({ url, method: 'get', headers: {} } as InternalAxiosRequestConfig)
}

describe('weather mock permalink content', () => {
  it.each(WEATHER_SITE_FIXTURE.products.map(row => [row.summary.slug, row] as const))(
    'serves the site product %s with the site row id, headline and payload',
    async (slug, row) => {
      const response = await read(`/channels/weather/content/weather-desk/${slug}`)
      expect(isChannelContentReadDto(response.data)).toBe(true)
      expect(isWeatherProductDto(response.data)).toBe(true)
      const item = response.data as {
        id: string; headline: string; payload: unknown; permalink: string
      }
      expect(item.permalink).toBe(row.summary.permalink)
      expect(item.id).toBe(row.summary.id)
      expect(item.headline).toBe(row.summary.headline)
      expect(item.payload).toEqual(row.summary.payload)
    },
  )

  it('serves the forecast the site links to, passing the forecast guard', async () => {
    const permalink = WEATHER_SITE_FIXTURE.forecast?.permalink ?? ''
    const response = await read(`/channels${permalink.replace('/weather', '/weather/content')}`)
    expect(isForecastDto(response.data)).toBe(true)
  })

  it('serves a retracted product as the tombstone shape (no headline, no body)', async () => {
    const response = await read('/channels/weather/content/weather-desk/tornado-warning-0')
    const body = response.data as Record<string, unknown>
    expect(body.state).toBe('retracted')
    expect(body).not.toHaveProperty('headline')
    expect(body).not.toHaveProperty('bodyHtml')
    expect(body).not.toHaveProperty('payload')
  })

  it('an unknown weather permalink is still the one 404', async () => {
    await expect(read('/channels/weather/content/weather-desk/nope')).rejects.toMatchObject({
      response: { status: 404 },
    })
  })

  it('is permalink-only: the foundation weather list does not grow', async () => {
    const response = await read('/channels/weather/content')
    const listed = new Set((response.data as { items: { slug: string }[] }).items.map(i => i.slug))
    // The one weather item the foundation fixtures already list is not ours to count.
    for (const entry of WEATHER_MOCK_PERMALINK_CONTENT.filter(e => e.slug !== 'tornado-warning-1')) {
      expect(listed.has(entry.slug)).toBe(false)
    }
  })
})

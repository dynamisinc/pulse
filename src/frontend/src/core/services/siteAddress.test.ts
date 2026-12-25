/**
 * core/services/siteAddress.test.ts
 * ---------------------------------------------------------------------------
 * #322: every API call and the live feed name the site the page was opened at, and only
 * when the build switch is exactly `true`. Uses the REAL `api` instance (its interceptor is
 * what is under test) with a recording adapter.
 */
import axios, { type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveHubUrl } from '../realtime/connection'
import { logout } from '../auth/logout'
import { clearTokens, setTokens } from '../auth/tokenStore'
import { api, endRefreshCooldown } from './api'
import { SITE_HEADER, currentSiteAddress } from './siteAddress'

const originalAdapter = api.defaults.adapter
let sent: { url: string | undefined; site: unknown; auth: unknown }[] = []

function record(config: InternalAxiosRequestConfig) {
  sent.push({
    url: config.url,
    site: config.headers.get(SITE_HEADER) ?? null,
    auth: config.headers.get('Authorization') ?? null,
  })
}

const ok = (config: InternalAxiosRequestConfig, data: unknown = {}) => ({
  data, status: 200, statusText: 'OK', headers: {}, config,
})

beforeEach(() => {
  sent = []
  clearTokens()
  endRefreshCooldown()
  api.defaults.adapter = config => {
    record(config)
    return Promise.resolve(ok(config))
  }
})

afterEach(() => {
  api.defaults.adapter = originalAdapter
  vi.unstubAllEnvs()
  clearTokens()
})

describe('switch off (the default)', () => {
  it.each(['', 'false', 'TRUE', '1'])('sends nothing for %j', async value => {
    vi.stubEnv('VITE_SEND_SITE_ADDRESS', value)
    expect(currentSiteAddress()).toBeNull()
    await api.get('/exercise-context')
    expect(sent[0]?.site).toBeNull()
    expect(resolveHubUrl()).not.toContain('?')
  })
})

describe('switch on', () => {
  beforeEach(() => vi.stubEnv('VITE_SEND_SITE_ADDRESS', 'true'))

  it('names the host of the address bar, without a port', async () => {
    expect(currentSiteAddress()).toBe(window.location.hostname)
    await api.get('/exercise-context')
    expect(sent[0]?.site).toBe(window.location.hostname)
  })

  it('names the site on the live feed URL, on the shared API address', () => {
    vi.stubEnv('VITE_API_URL', 'https://api.example.test/api')
    expect(resolveHubUrl())
      .toBe(`https://api.example.test/hubs/exercise?pulse_site=${window.location.hostname}`)
  })

  it('names the site on the first call, the silent refresh and the retry', async () => {
    setTokens({ token: 'old', refreshToken: 'refresh-old' })
    const adapter: AxiosAdapter = config => {
      record(config)
      if (config.url === '/auth/refresh') {
        return Promise.resolve(ok(config, { token: 'new', refreshToken: 'refresh-new' }))
      }
      if (config.headers.get('Authorization') === 'Bearer old') {
        const response = { ...ok(config), status: 401 }
        return Promise.reject(new axios.AxiosError('401', undefined, config, {}, response))
      }
      return Promise.resolve(ok(config))
    }
    api.defaults.adapter = adapter

    await api.get('/session')

    expect(sent.map(call => call.url)).toEqual(['/session', '/auth/refresh', '/session'])
    expect(sent.every(call => call.site === window.location.hostname)).toBe(true)
    expect(sent[1]?.auth).toBeNull()
  })

  it('names the site on logout', async () => {
    setTokens({ token: 'live', refreshToken: 'refresh' })
    await logout()
    const call = sent.find(({ url }) => url === '/auth/logout')
    expect(call).toMatchObject({ site: window.location.hostname, auth: 'Bearer live' })
  })
})

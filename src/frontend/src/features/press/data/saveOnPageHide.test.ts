/** Cold-review W-4: the pagehide save is a keepalive fetch (client base URL and token). */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../mocks', async importOriginal => ({
  ...(await importOriginal<typeof import('../mocks')>()),
  USE_MOCK_PRESS: false,
}))
vi.mock('@/core/auth/tokenStore', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/tokenStore')>()),
  getAccessToken: () => 'tok-1',
}))

afterEach(() => vi.unstubAllGlobals())

describe('saveOnPageHide', () => {
  it('PUTs an existing draft and POSTs a new one with keepalive and the bearer token', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)
    const { saveOnPageHide } = await import('./pressApi')
    const body = { headline: 'h', version: 2 } as never
    saveOnPageHide('r 1', body)
    saveOnPageHide(null, body)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
    expect(url).toMatch(/\/press\/releases\/r%201$/)
    expect(init).toMatchObject({ method: 'PUT', keepalive: true })
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok-1')
    expect((fetchSpy.mock.calls[1] as [string, RequestInit])[1].method).toBe('POST')
  })

  it('never throws when fetch does', async () => {
    vi.stubGlobal('fetch', () => { throw new Error('too big') })
    const { saveOnPageHide } = await import('./pressApi')
    expect(() => saveOnPageHide('r1', {} as never)).not.toThrow()
  })
})

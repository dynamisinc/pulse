/**
 * features/controller/avatarLibrary/useAuthedImageUrl.test.tsx
 * The bearer-authed image loader in LIVE mode (persona-management story 05, #57): the bytes are
 * fetched through the shared axios client as a blob and served as an object URL (the `/api` prefix
 * is stripped), revoked on unmount / url change, cached per host so a remount never refetches, and
 * a failure is the `error` status. Mock mode returns the url as is.
 */
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { revokeAll, useAuthedImageUrl, type AuthedImageCache } from './useAuthedImageUrl'

const mode = vi.hoisted(() => ({ mock: false }))
vi.mock('@/core/config/mockData', () => ({
  get USE_MOCK_DATA() {
    return mode.mock
  },
}))

let counter = 0
const create = vi.fn(() => `blob:test/${(counter += 1)}`)
const revoke = vi.fn()

beforeEach(() => {
  mode.mock = false
  counter = 0
  create.mockClear()
  revoke.mockClear()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }))
})
afterEach(() => vi.restoreAllMocks())

const ok = () => vi.spyOn(api, 'get').mockResolvedValue({ data: new Blob(['x']) })

describe('useAuthedImageUrl', () => {
  it('fetches a blob through the shared client and returns an object URL', async () => {
    const get = ok()
    const { result } = renderHook(() => useAuthedImageUrl('/api/staff/avatar-library/citizen/a'))
    expect(result.current.status).toBe('loading')
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.url).toBe('blob:test/1')
    expect(get).toHaveBeenCalledWith('/staff/avatar-library/citizen/a', { responseType: 'blob' })
  })

  it('revokes its object URL on unmount', async () => {
    ok()
    const { result, unmount } = renderHook(() => useAuthedImageUrl('/api/x/a'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    unmount()
    expect(revoke).toHaveBeenCalledWith('blob:test/1')
  })

  it('revokes a URL that arrives after unmount', async () => {
    let resolve: (value: { data: Blob }) => void = () => undefined
    vi.spyOn(api, 'get').mockReturnValue(new Promise(done => { resolve = done }))
    const { unmount } = renderHook(() => useAuthedImageUrl('/api/x/a'))
    unmount()
    resolve({ data: new Blob(['x']) })
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:test/1'))
  })

  it('reports error on failure', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(new Error('401'))
    const { result } = renderHook(() => useAuthedImageUrl('/api/x/a'))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.url).toBeUndefined()
  })

  it('uses a host cache: no refetch on remount, host revokes', async () => {
    const get = ok()
    const cache: AuthedImageCache = new Map()
    const first = renderHook(() => useAuthedImageUrl('/api/x/a', cache))
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    first.unmount()
    expect(revoke).not.toHaveBeenCalled()
    const second = renderHook(() => useAuthedImageUrl('/api/x/a', cache))
    expect(second.result.current).toEqual({ url: 'blob:test/1', status: 'ready' })
    expect(get).toHaveBeenCalledTimes(1)
    revokeAll(cache)
    expect(revoke).toHaveBeenCalledWith('blob:test/1')
    expect(cache.size).toBe(0)
  })

  it('with a host cache, keeps a result that arrives after unmount (no revoke, no refetch)', async () => {
    let resolve: (value: { data: Blob }) => void = () => undefined
    const get = vi.spyOn(api, 'get').mockReturnValue(new Promise(done => { resolve = done }))
    const cache: AuthedImageCache = new Map()
    const first = renderHook(() => useAuthedImageUrl('/api/x/a', cache))
    first.unmount()
    resolve({ data: new Blob(['x']) })
    await waitFor(() => expect(cache.get('/api/x/a')).toBe('blob:test/1'))
    expect(revoke).not.toHaveBeenCalled()
    const second = renderHook(() => useAuthedImageUrl('/api/x/a', cache))
    expect(second.result.current).toEqual({ url: 'blob:test/1', status: 'ready' })
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('with a host cache, revokes a duplicate result and reuses the cached URL', async () => {
    const resolvers: Array<(value: { data: Blob }) => void> = []
    vi.spyOn(api, 'get').mockImplementation(
      () => new Promise(done => { resolvers.push(done) }),
    )
    const cache: AuthedImageCache = new Map()
    // Two tiles for the same url mount before either fetch lands.
    const one = renderHook(() => useAuthedImageUrl('/api/x/a', cache))
    const two = renderHook(() => useAuthedImageUrl('/api/x/a', cache))
    resolvers[0]?.({ data: new Blob(['x']) })
    await waitFor(() => expect(one.result.current.url).toBe('blob:test/1'))
    resolvers[1]?.({ data: new Blob(['x']) })
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:test/2'))
    await waitFor(() => expect(two.result.current.url).toBe('blob:test/1'))
    expect(cache.get('/api/x/a')).toBe('blob:test/1')
    expect(revoke).not.toHaveBeenCalledWith('blob:test/1')
  })

  it('returns the url untouched in mock mode', () => {
    mode.mock = true
    const get = ok()
    const { result } = renderHook(() => useAuthedImageUrl('/mock-media/a.svg'))
    expect(result.current).toEqual({ url: '/mock-media/a.svg', status: 'ready' })
    expect(get).not.toHaveBeenCalled()
  })
})

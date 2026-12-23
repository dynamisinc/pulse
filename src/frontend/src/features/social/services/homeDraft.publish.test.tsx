/**
 * The kept Home draft must never be sent twice: the LIVE publish is held open while the
 * composer unmounts (a visit to `/alerts`) and remounts.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, renderHook, screen } from '@testing-library/react'
import { AxiosError } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runSessionResets } from '@/core/auth/sessionReset'
import { BrandThemeProvider } from '@/features/participant-shell/BrandThemeProvider'
import { Composer } from '../components/Composer'
import {
  HOME_PUBLISH_TIMEOUT_MS,
  publishUnconfirmedMessage,
  useComposePost,
} from '../hooks/useComposePost'
import { uploadPickedMedia } from '@/core/media'
import { fakeFile, installFakeUploader } from '@/test/fakeMediaUploader'
import { publishPost } from './livePostActions'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/media', async importOriginal => ({
  ...await importOriginal<typeof import('@/core/media')>(),
  uploadPickedMedia: vi.fn(),
}))
vi.mock('./livePostActions', async importOriginal => ({
  ...await importOriginal<typeof import('./livePostActions')>(),
  publishPost: vi.fn(),
}))
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-live', timeZone: 'UTC' }),
}))
vi.mock('@/core/auth', () => ({
  useSession: () => ({
    personaId: 'persona-a', accountId: 'acct-a', actingHumanId: 'human-a', isReadOnly: false,
  }),
}))

let fail: (reason: unknown) => void = () => {}

/** A 500: nothing was created, so this is a plain 'failed'. */
const serverError = () => new AxiosError('down', 'ERR_BAD_RESPONSE', undefined, undefined, {
  status: 500, statusText: 'Server Error', data: {}, headers: {}, config: {} as never,
})

beforeEach(() => {
  runSessionResets()
  vi.mocked(publishPost).mockReset()
  vi.mocked(publishPost).mockImplementation(() => new Promise((_resolve, reject) => {
    fail = reject
  }))
})

const compose = () => renderHook(() => useComposePost({ keepDraft: true }))

function postAndLeave() {
  const first = compose()
  act(() => first.result.current.setText('Water is over the road'))
  act(() => first.result.current.publish())
  first.unmount()
}

describe('a publish in flight across a remount', () => {
  it('keeps the new composer locked until it settles, and sends once', async () => {
    postAndLeave()

    const second = compose()
    expect(second.result.current.text).toBe('Water is over the road')
    expect(second.result.current.isPublishing).toBe(true)
    expect(second.result.current.canPublish).toBe(false)
    act(() => second.result.current.publish())
    expect(publishPost).toHaveBeenCalledTimes(1)

    await act(async () => fail(serverError()))

    expect(second.result.current.isPublishing).toBe(false)
    expect(second.result.current.canPublish).toBe(true)
    expect(second.result.current.text).toBe('Water is over the road')
    expect(publishPost).toHaveBeenCalledTimes(1)
  })

  it('a session reset releases the lock, and a late settle does not touch the next one', async () => {
    postAndLeave()
    const failFirst = fail
    act(() => runSessionResets())

    const next = compose()
    expect(next.result.current.canPublish).toBe(false) // empty, not locked
    expect(next.result.current.isPublishing).toBe(false)
    act(() => next.result.current.setText('new session'))
    act(() => next.result.current.publish())
    await act(async () => failFirst(new Error('late')))

    expect(next.result.current.isPublishing).toBe(true)
  })
})

describe('a publish that settles unconfirmed after a remount', () => {
  // An unreadable 2xx (`publishPost` throws a plain Error): the post may already exist.
  const settleUnconfirmed = () => act(async () => fail(new Error('connection lost')))
  const warning = publishUnconfirmedMessage(false)

  it('shows the warning banner on the remounted composer, having sent once', async () => {
    postAndLeave()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrandThemeProvider><Composer keepDraft /></BrandThemeProvider>
      </QueryClientProvider>,
    )
    expect(screen.queryByTestId('composer-publish-error')).not.toBeInTheDocument()

    await settleUnconfirmed()

    expect(screen.getByTestId('composer-publish-error')).toHaveTextContent(warning)
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    expect(publishPost).toHaveBeenCalledTimes(1)
  })

  it('shows it to a composer mounted after it settled, until an edit', async () => {
    postAndLeave()
    await settleUnconfirmed()

    const second = compose()
    expect(second.result.current.publishErrorKind).toBe('unconfirmed')
    expect(second.result.current.publishError).toBe(warning)
    act(() => second.result.current.setText('Water is over the road now'))
    expect(second.result.current.publishError).toBeUndefined()
    second.unmount()

    expect(compose().result.current.publishError).toBeUndefined()
  })

  it('a new publish drops it', async () => {
    postAndLeave()
    await settleUnconfirmed()

    const second = compose()
    act(() => second.result.current.publish())

    expect(second.result.current.publishError).toBeUndefined()
  })

  it('a session reset drops it, and a late settle does not restore it', async () => {
    postAndLeave()
    await settleUnconfirmed()
    act(() => runSessionResets())
    expect(compose().result.current.publishError).toBeUndefined()

    postAndLeave()
    const late = fail
    act(() => runSessionResets())
    await act(async () => late(new Error('connection lost')))
    expect(compose().result.current.publishError).toBeUndefined()
  })
})

describe('a failed publish, remounted', () => {
  it('shows the same "failed" banner, offering Retry', async () => {
    postAndLeave()
    const second = compose()

    await act(async () => fail(serverError()))

    expect(second.result.current.publishErrorKind).toBe('failed')
    expect(second.result.current.publishError).toBeDefined()
    second.unmount()
    expect(compose().result.current.publishErrorKind).toBe('failed')
  })
})

describe('a publish that hangs', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('ends at the deadline, releasing the lock with the unconfirmed warning', async () => {
    vi.useFakeTimers()
    // Stands in for axios: a request given a timeout rejects when it passes.
    vi.mocked(publishPost).mockImplementation((_input, options) => new Promise((_ok, reject) => {
      const ms = options?.timeoutMs
      if (ms !== undefined) {
        setTimeout(() => reject(new AxiosError('timeout', 'ECONNABORTED')), ms)
      }
    }))
    postAndLeave()
    const second = compose()

    await act(async () => vi.advanceTimersByTimeAsync(HOME_PUBLISH_TIMEOUT_MS - 1))
    expect(second.result.current.isPublishing).toBe(true)
    await act(async () => vi.advanceTimersByTimeAsync(1))

    expect(second.result.current.isPublishing).toBe(false)
    expect(second.result.current.publishErrorKind).toBe('unconfirmed')
  })
})

describe('a failed post with photos, remounted', () => {
  async function postPhotoAndLeave(text: string) {
    const uploader = installFakeUploader(vi.mocked(uploadPickedMedia))
    const first = compose()
    act(() => first.result.current.setText(text))
    act(() => first.result.current.attachFiles([fakeFile('gate.png', 'image/png')]))
    await act(async () => uploader.byName('gate.png').resolve())
    const key = first.result.current.attachments[0]?.key ?? ''
    act(() => first.result.current.setAttachmentAlt(key, 'Plant gate'))
    act(() => first.result.current.publish())
    expect(publishPost).toHaveBeenCalledTimes(1)
    first.unmount()
  }

  it.each([
    ['a photo-only post', ''],
    ['a post with text and a photo', 'Water is over the road'],
  ])('%s: the failed banner has no Retry and says the photos are gone', async (_label, text) => {
    await postPhotoAndLeave(text)
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrandThemeProvider><Composer keepDraft /></BrandThemeProvider>
      </QueryClientProvider>,
    )

    await act(async () => fail(serverError()))

    const banner = screen.getByTestId('composer-publish-error')
    expect(banner).toHaveTextContent("Your photos weren't kept — add them again")
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    expect(publishPost).toHaveBeenCalledTimes(1)
  })

  it('a composer that never left keeps its tray and its Retry', async () => {
    const uploader = installFakeUploader(vi.mocked(uploadPickedMedia))
    const view = compose()
    act(() => view.result.current.attachFiles([fakeFile('gate.png', 'image/png')]))
    await act(async () => uploader.byName('gate.png').resolve())
    const key = view.result.current.attachments[0]?.key ?? ''
    act(() => view.result.current.setAttachmentAlt(key, 'Plant gate'))
    act(() => view.result.current.publish())

    await act(async () => fail(serverError()))

    expect(view.result.current.publishErrorKind).toBe('failed')
    expect(view.result.current.mediaNotKept).toBe(false)
  })
})

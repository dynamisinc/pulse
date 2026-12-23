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

describe('a failed publish with attachments, remounted', () => {
  async function attachAndPost(view: ReturnType<typeof compose>, text: string) {
    const uploader = installFakeUploader(vi.mocked(uploadPickedMedia))
    act(() => view.result.current.setText(text))
    act(() => view.result.current.attachFiles([fakeFile('gate.png', 'image/png')]))
    await act(async () => uploader.byName('gate.png').resolve())
    const key = view.result.current.attachments[0]?.key ?? ''
    act(() => view.result.current.setAttachmentAlt(key, 'Plant gate'))
    act(() => view.result.current.publish())
    expect(publishPost).toHaveBeenCalledTimes(1)
  }

  async function postPhotoAndLeave(text: string) {
    const first = compose()
    await attachAndPost(first, text)
    first.unmount()
  }

  const renderComposer = () => render(
    <QueryClientProvider client={new QueryClient()}>
      <BrandThemeProvider><Composer keepDraft /></BrandThemeProvider>
    </QueryClientProvider>,
  )

  const note = () => screen.queryByTestId('composer-lost-attachments')
  const ADD_AGAIN = "Your attachments weren't kept — add them again"
  const CHECK_FIRST = "Your attachments weren't kept. Check the feed before you post again."

  const refusal = () => new AxiosError('no', 'ERR_BAD_REQUEST', undefined, undefined, {
    status: 400, statusText: 'Bad Request', data: {}, headers: {}, config: {} as never,
  })

  it.each([
    ['failed, photo only', '', serverError, ADD_AGAIN],
    ['failed, text and photo', 'Water is over the road', serverError, ADD_AGAIN],
    ['refused', 'Water is over the road', refusal, ADD_AGAIN],
    ['unconfirmed', 'Water is over the road', () => new Error('unreadable'), CHECK_FIRST],
  ])('%s: says the attachments are gone and offers no Retry', async (_l, text, reason, words) => {
    await postPhotoAndLeave(text)
    renderComposer()

    await act(async () => fail(reason()))

    expect(note()?.textContent).toBe(words)
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    expect(publishPost).toHaveBeenCalledTimes(1)
  })

  it('keeps the notice through edits and another remount, until the next publish', async () => {
    await postPhotoAndLeave('Water is over the road')
    await act(async () => fail(serverError()))

    const second = compose()
    act(() => second.result.current.setText('Water is over the road again'))
    expect(second.result.current.publishError).toBeUndefined()
    expect(second.result.current.lostAttachments).toBe('failed')
    second.unmount()

    const third = compose()
    expect(third.result.current.lostAttachments).toBe('failed')
    act(() => third.result.current.publish())
    expect(third.result.current.lostAttachments).toBeUndefined()
    third.unmount()
    expect(compose().result.current.lostAttachments).toBeUndefined()
  })

  it('a text-only failure keeps its Retry and says nothing about attachments', async () => {
    postAndLeave()
    renderComposer()

    await act(async () => fail(serverError()))

    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(note()).not.toBeInTheDocument()
  })

  it('moves focus to the text area when Post is disabled under it', async () => {
    await postPhotoAndLeave('')
    renderComposer()
    const post = screen.getByRole('button', { name: 'Posting…' })
    act(() => post.focus())

    await act(async () => fail(serverError()))

    expect(post).toBeDisabled()
    expect(screen.getByRole('textbox', { name: 'Post text' })).toHaveFocus()
  })

  it('a composer that never left keeps its tray, its Retry and no notice', async () => {
    const view = compose()
    await attachAndPost(view, '')

    await act(async () => fail(serverError()))
    expect(view.result.current.publishErrorKind).toBe('failed')
    expect(view.result.current.lostAttachments).toBeUndefined()
    act(() => view.result.current.setText('an edit'))
    expect(view.result.current.lostAttachments).toBeUndefined()
  })
})

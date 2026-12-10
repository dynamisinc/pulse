/**
 * features/controller/content/useDraftEditor.test.tsx
 * ---------------------------------------------------------------------------
 * The editor shell's draft state machine, against a scripted `useContentActions` (so every save is
 * observable and can be held open):
 *
 *   - H-2   `change(patch)` then `save()` in ONE handler PUTs the patched body (refs are written
 *           synchronously, not after a render);
 *   - M-1   saves are serialized: autosave in flight + a second save + a third never PUT the same
 *           version twice and never conflict with themselves;
 *   - edit during a save is kept and autosaved next; autosave waits the debounce and restarts
 *           on a new edit;
 *   - M-2   unmounting flushes a pending create / edit draft; `discardPending` suppresses it;
 *   - M-6   a 409 stops saving, `reload` adopts the server's item, `overwrite` re-sends what was
 *           typed over the server's version;
 *   - `draftEpoch` moves only on a wholesale replacement;
 *   - a 400 surfaces the server's messages and keeps the draft dirty.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { ChannelContentStaffDto, ContentWriteRequest } from '@/features/channels/contract'
import { contentMockControls, resetContentMock } from './contentMock'
import { DRAFT_ID, serverItem } from './contentTestKit'
import { AUTOSAVE_DELAY_MS, useDraftEditor } from './useDraftEditor'
import { ContentApiError } from './types'

const actions = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  get: vi.fn(),
}))
vi.mock('./useContentData', () => ({ useContentActions: () => actions }))

// Whether a staff session exists (the unmount flush is skipped without one).
const auth = vi.hoisted(() => ({ session: { role: 'controller' } as object | undefined }))
vi.mock('@/core/auth', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth')>()),
  useOptionalSession: () => auth.session,
}))

let draftItem: ChannelContentStaffDto
let server: { version: number }

/** A tiny server: a PUT must carry the current version, else a 409 with the item as it is. */
function installServer(): void {
  server = { version: draftItem.version }
  actions.update.mockImplementation(async (id: string, body: ContentWriteRequest) => {
    if (body.version !== server.version) {
      throw new ContentApiError('conflict', 409, ['Changed by someone else.'], {
        ...draftItem, version: server.version,
      })
    }
    server.version += 1
    return { ...draftItem, id, headline: body.headline, version: server.version }
  })
}

function mount(
  item: ChannelContentStaffDto | null = draftItem,
  extra: { hold?: boolean, onFlushFailed?: (messages: readonly string[]) => void } = {},
) {
  return renderHook(() => useDraftEditor({
    kind: 'article',
    initialItem: item,
    defaultOutletId: '',
    ...extra,
  }))
}

beforeEach(() => {
  vi.useFakeTimers()
  auth.session = { role: 'controller' }
  resetContentMock()
  draftItem = serverItem(DRAFT_ID)
  actions.create.mockReset()
  actions.update.mockReset()
  actions.get.mockReset()
  installServer()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('change then save in one handler (H-2)', () => {
  it('PUTs the patched body, not the stale one', async () => {
    const { result } = mount()
    await act(async () => {
      result.current.change({ headline: 'Patched headline' })
      await result.current.save()
    })
    expect(actions.update).toHaveBeenCalledTimes(1)
    expect(actions.update).toHaveBeenCalledWith(
      DRAFT_ID,
      expect.objectContaining({ headline: 'Patched headline', version: draftItem.version }),
    )
    expect(result.current.saveState).toBe('saved')
    expect(result.current.draft.version).toBe(server.version)
  })

  it('draftNow() is current inside the handler that just changed it', () => {
    const { result } = mount()
    act(() => {
      result.current.change({ headline: 'Now' })
      expect(result.current.draftNow().headline).toBe('Now')
    })
  })
})

describe('serialized saves (M-1)', () => {
  it('autosave in flight + two more saves = sequential PUTs, each on the version the last returned', async () => {
    const { result } = mount()
    let release: () => void = () => undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    const real = actions.update.getMockImplementation()
    actions.update.mockImplementationOnce(async (id: string, body: ContentWriteRequest) => {
      await gate
      return real?.(id, body)
    })

    act(() => { result.current.change({ headline: 'first' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS) })
    expect(actions.update).toHaveBeenCalledTimes(1)

    // While the autosave is in flight: another edit, then Ctrl+S, then Publish's ensure-saved.
    act(() => { result.current.change({ headline: 'second' }) })
    let ctrlS: Promise<boolean> = Promise.resolve(false)
    let ensure: Promise<boolean> = Promise.resolve(false)
    act(() => {
      ctrlS = result.current.save()
      ensure = result.current.save()
    })
    expect(actions.update).toHaveBeenCalledTimes(1)
    await act(async () => {
      release()
      await Promise.all([ctrlS, ensure])
    })

    expect(actions.update).toHaveBeenCalledTimes(2)
    const versions = actions.update.mock.calls.map(call => (call[1] as ContentWriteRequest).version)
    expect(versions).toEqual([draftItem.version, draftItem.version + 1])
    expect((actions.update.mock.calls[1]?.[1] as ContentWriteRequest).headline).toBe('second')
    expect(result.current.conflict).toBeNull()
    expect(result.current.saveState).toBe('saved')
  })

  it('a queued save with nothing new sends nothing', async () => {
    const { result } = mount()
    await act(async () => {
      result.current.change({ headline: 'once' })
      await Promise.all([result.current.save(), result.current.save()])
    })
    expect(actions.update).toHaveBeenCalledTimes(1)
  })
})

describe('autosave', () => {
  it('waits for the debounce, restarts on a new edit, then saves', async () => {
    const { result } = mount()
    act(() => { result.current.change({ headline: 'a' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS - 1) })
    expect(actions.update).not.toHaveBeenCalled()
    act(() => { result.current.change({ headline: 'ab' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS - 1) })
    expect(actions.update).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(actions.update).toHaveBeenCalledTimes(1)
    expect((actions.update.mock.calls[0]?.[1] as ContentWriteRequest).headline).toBe('ab')
  })

  it('keeps an edit made during a save and autosaves it next', async () => {
    const { result } = mount()
    let release: () => void = () => undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    const real = actions.update.getMockImplementation()
    actions.update.mockImplementationOnce(async (id: string, body: ContentWriteRequest) => {
      await gate
      return real?.(id, body)
    })
    act(() => { result.current.change({ headline: 'one' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS) })
    act(() => { result.current.change({ headline: 'two' }) })
    await act(async () => { release(); await Promise.resolve() })
    expect(result.current.draft.headline).toBe('two')
    expect(result.current.saveState).toBe('dirty')
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS) })
    expect(actions.update).toHaveBeenCalledTimes(2)
    expect(result.current.saveState).toBe('saved')
  })
})

describe('hold', () => {
  it('holds the autosave while true and resumes when released', async () => {
    let hold = true
    const { result, rerender } = renderHook(() => useDraftEditor({
      kind: 'article', initialItem: draftItem, defaultOutletId: '', hold,
    }))
    act(() => { result.current.change({ headline: 'held back' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2) })
    expect(actions.update).not.toHaveBeenCalled()
    hold = false
    rerender()
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS) })
    expect(actions.update).toHaveBeenCalledTimes(1)
  })
})

describe('adoptFeatured (M3)', () => {
  it('takes the server rank and version but keeps the working draft and the epoch', () => {
    const published = contentMockControls.snapshot().find(item => item.status === 'published')
    const { result } = mount(published ?? null)
    const epoch = result.current.draftEpoch
    act(() => { result.current.change({ headline: 'held revise edit' }) })
    act(() => {
      result.current.adoptFeatured({
        ...(published as ChannelContentStaffDto), featuredRank: 5, version: 77,
      })
    })
    expect(result.current.draft.headline).toBe('held revise edit')
    expect(result.current.draft.featuredRank).toBe(5)
    expect(result.current.draft.version).toBe(77)
    expect(result.current.item?.featuredRank).toBe(5)
    expect(result.current.draftEpoch).toBe(epoch)
    expect(result.current.hasPendingChanges()).toBe(true)
  })
})

describe('leaving (M-2)', () => {
  it('flushes a pending draft on unmount', async () => {
    const { result, unmount } = mount()
    act(() => { result.current.change({ headline: 'typed then left' }) })
    expect(result.current.hasPendingChanges()).toBe(true)
    await act(async () => { unmount(); await Promise.resolve() })
    expect(actions.update).toHaveBeenCalledTimes(1)
    expect((actions.update.mock.calls[0]?.[1] as ContentWriteRequest).headline).toBe('typed then left')
  })

  it('does not flush after discardPending', async () => {
    const { result, unmount } = mount()
    act(() => { result.current.change({ headline: 'thrown away' }) })
    act(() => { result.current.discardPending() })
    expect(result.current.hasPendingChanges()).toBe(false)
    await act(async () => { unmount(); await Promise.resolve() })
    expect(actions.update).not.toHaveBeenCalled()
  })

  it('skips the flush when there is no session (sign-out), instead of PUTting with dead credentials', async () => {
    auth.session = undefined
    const { result, unmount } = mount()
    act(() => { result.current.change({ headline: 'typed, then signed out' }) })
    await act(async () => { unmount(); await Promise.resolve() })
    expect(actions.update).not.toHaveBeenCalled()
  })

  it('reports a refused flush through onFlushFailed with the server\'s words', async () => {
    actions.update.mockRejectedValueOnce(new ContentApiError('invalid', 400, ['Headline is too long.']))
    const onFlushFailed = vi.fn()
    const { result, unmount } = mount(draftItem, { onFlushFailed })
    act(() => { result.current.change({ headline: 'refused on the way out' }) })
    await act(async () => { unmount(); await Promise.resolve(); await Promise.resolve() })
    expect(onFlushFailed).toHaveBeenCalledWith(['Headline is too long.'])
  })

  it('never flushes a held revise draft (a published item is not autosaved)', async () => {
    const published = contentMockControls.snapshot().find(item => item.status === 'published')
    expect(published).toBeTruthy()
    const { result, unmount } = mount(published ?? null)
    act(() => { result.current.change({ headline: 'held' }) })
    expect(result.current.mode).toBe('revise')
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2) })
    await act(async () => { unmount(); await Promise.resolve() })
    expect(actions.update).not.toHaveBeenCalled()
  })

  it('flushes a new draft only when it is creatable', async () => {
    actions.create.mockResolvedValue(draftItem)
    const { result, unmount } = renderHook(() =>
      useDraftEditor({ kind: 'article', initialItem: null, defaultOutletId: draftItem.outlet.id }))
    act(() => { result.current.change({ bodyHtml: '<p>no headline</p>' }) })
    await act(async () => { unmount(); await Promise.resolve() })
    expect(actions.create).not.toHaveBeenCalled()
  })
})

describe('conflict (M-6)', () => {
  async function conflicted() {
    const hook = mount()
    server.version += 1 // someone else saved
    await act(async () => {
      hook.result.current.change({ headline: 'mine' })
      await hook.result.current.save()
    })
    return hook
  }

  it('stops saving on a 409 and refuses further saves', async () => {
    const { result } = await conflicted()
    expect(result.current.saveState).toBe('conflict')
    expect(result.current.conflict?.current?.version).toBe(server.version)
    actions.update.mockClear()
    let ok = true
    await act(async () => { ok = await result.current.save() })
    expect(ok).toBe(false)
    expect(actions.update).not.toHaveBeenCalled()
  })

  it('reload adopts the server item, drops local edits and bumps the epoch', async () => {
    const { result } = await conflicted()
    const epoch = result.current.draftEpoch
    await act(async () => { await result.current.reload() })
    expect(result.current.conflict).toBeNull()
    expect(result.current.draft.headline).toBe(draftItem.headline)
    expect(result.current.draft.version).toBe(server.version)
    expect(result.current.draftEpoch).toBe(epoch + 1)
  })

  it('overwrite keeps what was typed and re-sends it over the server version', async () => {
    const { result } = await conflicted()
    const epoch = result.current.draftEpoch
    actions.update.mockClear()
    let ok = false
    await act(async () => { ok = await result.current.overwrite() })
    expect(ok).toBe(true)
    expect(actions.update).toHaveBeenCalledTimes(1)
    expect(actions.update).toHaveBeenCalledWith(
      DRAFT_ID,
      expect.objectContaining({ headline: 'mine', version: server.version - 1 }),
    )
    expect(result.current.conflict).toBeNull()
    expect(result.current.saveState).toBe('saved')
    expect(result.current.draft.headline).toBe('mine')
    expect(result.current.draftEpoch).toBe(epoch + 1)
  })
})

describe('draftEpoch', () => {
  it('does not move for an ordinary change or a save, only for adopt', async () => {
    const { result } = mount()
    const start = result.current.draftEpoch
    await act(async () => {
      result.current.change({ headline: 'typed' })
      await result.current.save()
    })
    expect(result.current.draftEpoch).toBe(start)
    act(() => { result.current.adopt({ ...draftItem, headline: 'from elsewhere', version: 99 }) })
    expect(result.current.draftEpoch).toBe(start + 1)
    expect(result.current.draft.headline).toBe('from elsewhere')
  })
})

describe('validation', () => {
  it('surfaces the server messages and keeps the state out of "saved"', async () => {
    actions.update.mockRejectedValueOnce(new ContentApiError('invalid', 400, ['Headline is too long.', 'Pick a category.']))
    const { result } = mount()
    await act(async () => {
      result.current.change({ headline: 'x' })
      await result.current.save()
    })
    expect(result.current.validation.messages).toEqual(['Headline is too long.', 'Pick a category.'])
    expect(result.current.saveState).toBe('error')
  })

  it('a new draft with no headline is refused locally with a readable message', async () => {
    const { result } = renderHook(() =>
      useDraftEditor({ kind: 'article', initialItem: null, defaultOutletId: draftItem.outlet.id }))
    let ok = true
    await act(async () => { ok = await result.current.save() })
    expect(ok).toBe(false)
    expect(result.current.validation.messages[0]).toMatch(/outlet and enter a headline/)
    expect(actions.create).not.toHaveBeenCalled()
  })
})

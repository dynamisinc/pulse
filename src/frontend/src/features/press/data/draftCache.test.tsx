/**
 * Press fault F3 (review S-003): a write in this tab that moves a release out of draft, or
 * deletes it, never leaves it in the cached "Your drafts" list.
 */
import { describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { api } from '@/core/services/api'
import type { ReleaseAuthorDto } from '../contract'
import { MOCK_PUBLISHED_RELEASE_AUTHOR, MOCK_RETURNED_RELEASE_AUTHOR } from '../mocks'
import { installComposerHarness } from '../composer/sheet/testing/composerTestUtils'
import { dropDraft, refreshDrafts, settleDraft } from './draftCache'
import { pressDraftsKey } from './pressKeys'
import { useDeleteRelease, useSaveRelease } from './useRelease'

vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'UTC' }),
}))

installComposerHarness()

const KEY = pressDraftsKey('ex-1')
const draft = (id: string): ReleaseAuthorDto =>
  ({ ...MOCK_RETURNED_RELEASE_AUTHOR, id, state: 'draft', returnNote: null })

function seeded() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(KEY, [draft('a'), draft('b')])
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  return { client, invalidate }
}

const ids = (client: QueryClient) =>
  client.getQueryData<readonly ReleaseAuthorDto[]>(KEY)?.map(r => r.id)

describe('the drafts cache', () => {
  it('drops a release that left draft at once, and reads the list again', () => {
    const { client, invalidate } = seeded()
    settleDraft(client, 'ex-1', { ...MOCK_PUBLISHED_RELEASE_AUTHOR, id: 'a' })
    expect(ids(client)).toEqual(['b'])
    expect(invalidate).toHaveBeenCalledWith({ queryKey: KEY })
  })

  it('drops a release submitted for approval or scheduled', () => {
    for (const state of ['pending_approval', 'scheduled'] as const) {
      const { client } = seeded()
      settleDraft(client, 'ex-1', { ...draft('b'), state })
      expect(ids(client)).toEqual(['a'])
    }
  })

  it('keeps a release that is (again) a draft, and reads the list again', () => {
    const { client, invalidate } = seeded()
    settleDraft(client, 'ex-1', draft('a'))
    expect(ids(client)).toEqual(['a', 'b'])
    expect(invalidate).toHaveBeenCalledWith({ queryKey: KEY })
  })

  it('leaves an empty cache empty', () => {
    const client = new QueryClient()
    dropDraft(client, 'ex-1', 'a')
    refreshDrafts(client, 'ex-1')
    expect(client.getQueryData(KEY)).toBeUndefined()
  })

  it('a save reads the drafts list again (a new draft, or a returned one saved back)', async () => {
    vi.spyOn(api, 'post').mockResolvedValue({ data: draft('c'), status: 201 })
    const { client, invalidate } = seeded()
    const wrapper = ({ children }: { readonly children: ReactNode }) =>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result } = renderHook(() => useSaveRelease(), { wrapper })
    await act(() => result.current.mutateAsync({ id: null, body: {} as never }))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: KEY })
    expect(ids(client)).toEqual(['a', 'b'])
  })

  it('a delete drops the draft and reads the list again', async () => {
    vi.spyOn(api, 'delete').mockResolvedValue({ data: null, status: 204 })
    const { client, invalidate } = seeded()
    const wrapper = ({ children }: { readonly children: ReactNode }) =>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result } = renderHook(() => useDeleteRelease(), { wrapper })
    await act(() => result.current.mutateAsync('a'))
    expect(ids(client)).toEqual(['b'])
    expect(invalidate).toHaveBeenCalledWith({ queryKey: KEY })
  })
})

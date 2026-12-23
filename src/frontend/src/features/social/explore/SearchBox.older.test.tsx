/**
 * features/social/explore/SearchBox.older.test.tsx
 * ---------------------------------------------------------------------------
 * Search reaches posts older than the loaded ones (feeds-discovery/08, #345): the server is
 * searched once the query rests, and "Load older results" pages further back.
 */
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { AxiosRequestConfig } from 'axios'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { removedPosts } from '../services/removedPosts'
import { renderExplore, resetExplore, seedPost } from './exploreTestUtils'
import { SearchBox } from './SearchBox'

const START = Date.parse('2033-09-05T00:00:00Z')
const id = (n: number) => `found-${String(n).padStart(4, '0')}`

function seed(count: number) {
  for (let n = 1; n <= count; n += 1) {
    seedPost({
      id: id(n), text: `zephyr sighting ${n}`, at: new Date(START + n * 60_000).toISOString(),
    })
  }
}

type Params = Record<string, unknown> | undefined

/**
 * Serves the Explore baseline as empty, as if every match were older than the newest 200, and
 * hands the search read to `onSearch` when given.
 */
function onlyTheServerHasThem(onSearch?: () => Promise<unknown>) {
  const real = api.get.bind(api)
  return vi.spyOn(api, 'get').mockImplementation((async (
    url: string,
    config?: AxiosRequestConfig,
  ) => {
    const params = config?.params as Params
    if (url !== '/feed') return real(url, config)
    if (params?.q === undefined) return { data: [], status: 200 }
    if (onSearch !== undefined) await onSearch()
    return real(url, config)
  }) as typeof api.get)
}

async function search(query: string) {
  const user = userEvent.setup()
  renderExplore(<SearchBox />)
  await user.type(await screen.findByRole('searchbox'), query)
  return user
}

const results = () => screen.queryAllByTestId('search-post')

afterEach(() => {
  vi.restoreAllMocks()
  resetExplore()
  removedPosts.resetForTests()
})

describe('SearchBox: posts older than the loaded ones', () => {
  it('finds them on the server, one read per rested query, and pages further back', async () => {
    seed(53)
    const get = onlyTheServerHasThem()
    const user = await search('zephyr')

    await waitFor(() => expect(results()).toHaveLength(50), { timeout: 4000 })
    const reads = get.mock.calls
      .map(([, config]) => (config as AxiosRequestConfig | undefined)?.params as Params)
      .filter(params => params?.q !== undefined)
    expect(reads).toEqual([{ q: 'zephyr', take: 50 }])
    expect(screen.getByTestId('search-posts')).toHaveTextContent('50+ results')

    await user.click(screen.getByRole('button', { name: 'Load older results' }))
    await waitFor(() => expect(results()).toHaveLength(53))
    expect(screen.getByTestId('search-posts')).toHaveTextContent('53 results')
    expect(screen.queryByTestId('search-load-older')).not.toBeInTheDocument()
    act(() => { removedPosts.add(id(1)) })
    expect(results()).toHaveLength(52)
  }, 30_000)

  it('one press keeps going past server pages that only repeat loaded posts', async () => {
    seed(253) // The baseline holds the newest 200, so the first four server pages add nothing.
    const user = await search('zephyr')
    await user.click(await screen.findByRole('button', { name: /^Show all 200/ }, { timeout: 4000 }))
    await user.click(await screen.findByRole('button', { name: 'Load older results' }, {
      timeout: 4000,
    }))
    await waitFor(() => expect(results()).toHaveLength(250), { timeout: 4000 })
    await waitFor(() => expect(screen.getByTestId('search-load-older-status'))
      .toHaveTextContent('Loaded 50 older results'))
  }, 60_000)

  it('says "No results" only after the server has answered', async () => {
    let answer: (() => void) | undefined
    onlyTheServerHasThem(() => new Promise<void>(resolve => { answer = resolve }))
    await search('zephyr')
    expect(await screen.findByText('Searching…')).toBeInTheDocument()
    await waitFor(() => expect(answer).toBeDefined(), { timeout: 4000 })
    expect(screen.queryByTestId('search-empty')).not.toBeInTheDocument()
    expect(screen.getByTestId('search-live')).toBeEmptyDOMElement()

    await act(async () => answer?.())
    expect(await screen.findByTestId('search-empty')).toBeInTheDocument()
  }, 30_000)

  it('keeps the loaded matches when the server search fails, says so, and retries', async () => {
    seed(2)
    const real = api.get.bind(api)
    let down = true
    vi.spyOn(api, 'get').mockImplementation(((url: string, config?: AxiosRequestConfig) =>
      down && (config?.params as Params)?.q !== undefined
        ? Promise.reject(new Error('boom'))
        : real(url, config)) as typeof api.get)
    const user = await search('zephyr')

    expect(await screen.findByTestId('search-older-failed', {}, { timeout: 4000 }))
      .toHaveTextContent('Older posts couldn’t be searched.')
    expect(results()).toHaveLength(2)
    await waitFor(() => expect(screen.getByTestId('search-live')).toHaveTextContent(
      '2 posts and 0 people for “zephyr”. Older posts couldn’t be searched.',
    ), { timeout: 4000 })
    down = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() =>
      expect(screen.queryByTestId('search-older-failed')).not.toBeInTheDocument())
    expect(results()).toHaveLength(2)
  }, 30_000)
})

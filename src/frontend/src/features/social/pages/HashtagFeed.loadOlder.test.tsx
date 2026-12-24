/**
 * features/social/pages/HashtagFeed.loadOlder.test.tsx
 * ---------------------------------------------------------------------------
 * The hashtag page reads its posts from the server by tag, a page at a time (feeds-discovery/08,
 * #345), so a tagged post older than the feed's newest page is reachable.
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionProvider } from '@/core/auth'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { api } from '@/core/services/api'
import { ShellContextProvider } from '@/features/participant-shell/mountContract'
import { TAG_PAGE_SIZE } from '../hooks/useTagFeed'
import { postStore } from '../services/postStore'
import { removedPosts } from '../services/removedPosts'
import { HashtagFeed } from './HashtagFeed'

const START = Date.parse('2033-09-05T00:00:00Z')
const id = (n: number) => `tagged-${String(n).padStart(4, '0')}`

/** `count` tagged posts, each followed by an untagged one. Post 1 is the oldest and most liked. */
function seed(count: number) {
  for (let n = 1; n <= count; n += 1) {
    for (const tagged of [true, false]) {
      postStore.appendPost({
        id: tagged ? id(n) : `plain-${n}`,
        exerciseId: 'ex-mock-0001',
        authorPersonaId: 'persona-fairhavenwater',
        actingHumanId: 'human-simcell-utility',
        text: tagged ? `Update ${n} #PageTag` : `Update ${n} #PageTagOther`,
        counts: { reply: 0, repost: 0, like: tagged && n === 1 ? 900 : 0 },
        createdWallClock: '2026-07-01T00:00:00.000Z',
        scenarioTime: new Date(START + n * 60_000).toISOString(),
        origin: 'controller-as-persona',
      })
    }
  }
}

function renderTag() {
  return render(
    <ExerciseContextProvider>
      <SessionProvider>
        <ShellContextProvider
          value={{ variant: 'full', scenarioNow: new Date('2033-09-06T15:00:00.000Z') }}
        >
          <HashtagFeed tag="pagetag" />
        </ShellContextProvider>
      </SessionProvider>
    </ExerciseContextProvider>,
  )
}

const shownIds = () =>
  screen.queryAllByTestId('post-card').map(card => card.getAttribute('data-post-id'))

afterEach(() => {
  vi.restoreAllMocks()
  postStore.resetForTests()
  removedPosts.resetForTests()
})

describe('HashtagFeed: load older posts', () => {
  it('asks the server for the tag only, counts honestly, and reaches the oldest post', async () => {
    seed(TAG_PAGE_SIZE + 3)
    const get = vi.spyOn(api, 'get')
    const user = userEvent.setup()
    renderTag()

    expect(await screen.findByTestId('hashtag-post-count')).toHaveTextContent('100+ posts')
    const read = get.mock.calls.find(([url]) => url === '/feed')
    expect(read?.[1]).toMatchObject({ params: { tag: 'pagetag', take: TAG_PAGE_SIZE } })
    expect(JSON.stringify(read?.[1])).not.toContain('exerciseId')

    await user.click(screen.getByTestId('hashtag-load-older'))
    await waitFor(() => expect(shownIds()).toHaveLength(TAG_PAGE_SIZE + 3))
    expect(shownIds().at(-1)).toBe(id(1))
    expect(screen.getByTestId('hashtag-post-count')).toHaveTextContent('103 posts')
    expect(screen.queryByTestId('hashtag-load-older')).not.toBeInTheDocument()
  }, 30_000)

  it('Top ranks an older page below what is shown until Top is chosen again', async () => {
    seed(TAG_PAGE_SIZE + 3)
    const user = userEvent.setup()
    renderTag()
    await user.click(await screen.findByRole('tab', { name: 'Top' }))
    const first = shownIds()[0]
    await user.click(await screen.findByTestId('hashtag-load-older'))
    await waitFor(() => expect(shownIds()).toHaveLength(TAG_PAGE_SIZE + 3))
    expect(shownIds()[0]).toBe(first)
    expect(shownIds()[TAG_PAGE_SIZE]).toBe(id(1))

    await user.click(screen.getByRole('tab', { name: 'Recent' }))
    await user.click(screen.getByRole('tab', { name: 'Top' }))
    expect(shownIds()[0]).toBe(id(1))
  }, 30_000)

  it('drops a taken-down post at once', async () => {
    seed(3)
    renderTag()
    await waitFor(() => expect(shownIds()).toHaveLength(3))
    act(() => { removedPosts.add(id(2)) })
    expect(shownIds()).toEqual([id(3), id(1)])
    expect(screen.getByTestId('hashtag-post-count')).toHaveTextContent('2 posts')
  })
})

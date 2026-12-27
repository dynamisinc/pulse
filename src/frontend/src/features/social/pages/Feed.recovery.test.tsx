/**
 * features/social/pages/Feed.recovery.test.tsx
 * ---------------------------------------------------------------------------
 * After a lost connection is back, the feed offers the posts it missed straight away, not when
 * the next post happens to arrive.
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionProvider } from '@/core/auth'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import {
  ShellContextProvider, type ShellVariant,
} from '@/features/participant-shell/mountContract'
import { personaIdForHandle } from '@/features/personas'
import { toParticipantView, type ParticipantPostView, type Post } from '@/features/social'
import type { FeedStreamSource } from '../services/feedStreamSource'
import { postStore } from '../services/postStore'

const recovery = vi.hoisted(() => ({
  handlers: new Set<() => void>(),
  arrivals: new Set<(post: ParticipantPostView) => void>(),
}))

// A stream that is cut off: posts reach the server (`postStore`) and never this source.
vi.mock('../services/feedStreamSource', async importOriginal => {
  const source: FeedStreamSource = {
    mode: 'realtime',
    gaps: 1,
    subscribe: handler => {
      recovery.arrivals.add(handler)
      return () => recovery.arrivals.delete(handler)
    },
    subscribeRecovered: handler => {
      recovery.handlers.add(handler)
      return () => recovery.handlers.delete(handler)
    },
    start: () => Promise.resolve(),
    stop: () => undefined,
  }
  return {
    ...(await importOriginal<typeof import('../services/feedStreamSource')>()),
    defaultFeedStreamSource: source,
  }
})

const { Feed } = await import('./Feed')

function missedPost(id: string, overrides: Partial<Post> = {}): Post {
  return {
    id,
    exerciseId: 'ex-mock-0001',
    authorPersonaId: personaIdForHandle('FairhavenWater'),
    actingHumanId: 'human-simcell-utility',
    text: `Missed ${id}`,
    counts: { reply: 0, repost: 0, like: 0 },
    createdWallClock: '2026-07-01T00:00:00.000Z',
    scenarioTime: '2033-09-04T14:59:00Z',
    origin: 'controller-as-persona',
    ...overrides,
  }
}

async function renderFeed(variant: ShellVariant = 'full') {
  render(
    <ExerciseContextProvider>
      <SessionProvider>
        <ShellContextProvider
          value={{ variant, scenarioNow: new Date('2033-09-04T15:00:00.000Z') }}
        >
          <Feed />
        </ShellContextProvider>
      </SessionProvider>
    </ExerciseContextProvider>,
  )
  await screen.findAllByTestId('post-card')
}

const reconnect = () => act(() => recovery.handlers.forEach(handler => handler()))
const shownIds = () =>
  screen.getAllByTestId('post-card').map(card => card.getAttribute('data-post-id'))

beforeEach(() => {
  vi.spyOn(Math, 'random').mockReturnValue(0)
})
afterEach(() => {
  vi.restoreAllMocks()
  postStore.resetForTests()
})

describe('Feed: back after a lost connection', () => {
  it('raises the pill for the missed posts only, and a tap shows them', async () => {
    const user = userEvent.setup()
    await renderFeed()
    act(() => {
      postStore.appendPost(missedPost('missed-1'))
      postStore.appendPost(missedPost('missed-2'))
      postStore.appendPost(missedPost('missed-reply', {
        inReplyTo: { postId: 'missed-1', authorHandle: 'FairhavenWater' },
      }))
    })
    expect(screen.queryByTestId('new-posts-pill')?.textContent ?? '').not.toMatch(/\d/)

    reconnect()
    await waitFor(() => expect(screen.getByTestId('new-posts-pill')).toHaveTextContent('2 new posts'))
    expect(shownIds()).not.toContain('missed-1') // the reader's place never moves by itself

    await user.click(screen.getByRole('button', { name: /2 new posts/i }))
    await waitFor(() => expect(shownIds()).toEqual(expect.arrayContaining(['missed-1', 'missed-2'])))
    expect(shownIds()).not.toContain('missed-reply')
    expect(shownIds().filter(id => id === 'missed-1')).toHaveLength(1)
  })

  it('counts a missed post once when the connection drops twice', async () => {
    await renderFeed()
    act(() => postStore.appendPost(missedPost('missed-1')))
    reconnect()
    await waitFor(() => expect(screen.getByTestId('new-posts-pill')).toHaveTextContent('1 new post'))
    reconnect()
    await act(() => new Promise(resolve => setTimeout(resolve, 50)))
    expect(screen.getByTestId('new-posts-pill')).toHaveTextContent('1 new post')
  })

  it('does not offer a post already on screen when the stream delivers it late', async () => {
    const user = userEvent.setup()
    await renderFeed()
    const missed = missedPost('missed-1')
    act(() => postStore.appendPost(missed))
    reconnect()
    await user.click(await screen.findByRole('button', { name: /1 new post/i }))
    await waitFor(() => expect(shownIds()).toContain('missed-1'))

    act(() => recovery.arrivals.forEach(handler => handler(toParticipantView(missed))))
    expect(screen.queryByRole('button', { name: /new post/i })).not.toBeInTheDocument()
    act(() => recovery.arrivals.forEach(handler => handler(toParticipantView(missedPost('next')))))
    expect(await screen.findByRole('button', { name: /1 new post/i })).toBeInTheDocument()
  })

  it('offers a read-only viewer nothing', async () => {
    await renderFeed('readOnly')
    expect(recovery.handlers.size).toBe(0)
  })
})

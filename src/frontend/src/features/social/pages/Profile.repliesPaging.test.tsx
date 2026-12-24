/**
 * features/social/pages/Profile.repliesPaging.test.tsx
 * ---------------------------------------------------------------------------
 * Posts & replies and Likes page the persona's own posts (feeds-discovery/08, #345). They used to
 * filter the exercise's newest 200, which hid a persona's older replies and older liked posts.
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { AxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionProvider } from '@/core/auth'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { api } from '@/core/services/api'
import { ShellContextProvider } from '@/features/participant-shell/mountContract'
import type { Post } from '@/features/social'
import { SocialDirectoryProvider } from '../layout/SocialDirectoryProvider'
import { postStore } from '../services/postStore'
import { Profile } from './Profile'

const OWN_ID = 'persona-dreyes_fh' // the mock viewer
const WATER_ID = 'persona-fairhavenwater'
const START = Date.parse('2033-09-05T00:00:00Z')

function seed(prefix: string, count: number, extra: Partial<Post>) {
  for (let n = 1; n <= count; n += 1) {
    postStore.appendPost({
      id: `${prefix}-${String(n).padStart(3, '0')}`,
      exerciseId: 'ex-mock-0001',
      authorPersonaId: WATER_ID,
      actingHumanId: 'human-1',
      text: `${prefix} ${n}`,
      counts: { reply: 0, repost: 0, like: 0 },
      createdWallClock: '2026-07-01T00:00:00.000Z',
      scenarioTime: new Date(START + n * 60_000).toISOString(),
      origin: 'controller-as-persona',
      ...extra,
    })
  }
}

function renderProfile(personaId: string) {
  return render(
    <ExerciseContextProvider>
      <SessionProvider>
        <ShellContextProvider
          value={{ variant: 'full', scenarioNow: new Date('2033-09-06T15:00:00.000Z') }}
        >
          <SocialDirectoryProvider>
            <Profile personaId={personaId} />
          </SocialDirectoryProvider>
        </ShellContextProvider>
      </SessionProvider>
    </ExerciseContextProvider>,
  )
}

const shown = (prefix: string) => screen.queryAllByTestId('post-card')
  .filter(card => card.getAttribute('data-post-id')?.startsWith(prefix)).length

beforeEach(() => postStore.resetForTests())
afterEach(() => {
  vi.restoreAllMocks()
  postStore.resetForTests()
})

describe('Profile: older replies and likes', () => {
  it('Posts & replies loads the persona’s replies a page at a time', async () => {
    seed('reply', 23, { inReplyTo: { postId: 'elsewhere', authorHandle: 'someone' } })
    const user = userEvent.setup()
    renderProfile(WATER_ID)
    await user.click(await screen.findByRole('tab', { name: 'Posts & replies' }))
    await waitFor(() => expect(shown('reply')).toBe(20))
    await user.click(screen.getByTestId('profile-load-older'))
    await waitFor(() => expect(shown('reply')).toBe(23))
  })

  it('Likes pages the viewer’s own likes and names no persona', async () => {
    seed('liked', 23, { viewer: { liked: true, reposted: false } })
    const get = vi.spyOn(api, 'get')
    const user = userEvent.setup()
    renderProfile(OWN_ID)
    await user.click(await screen.findByRole('tab', { name: 'Likes' }))
    await waitFor(() => expect(shown('liked')).toBe(20))
    await user.click(screen.getByTestId('profile-load-older'))
    await waitFor(() => expect(shown('liked')).toBe(23))
    const read = get.mock.calls.find(([url]) => url === '/feed')?.[1] as AxiosRequestConfig
    expect(read.params).toEqual({ includeReplies: true, likedByMe: true, take: 20 })
  })

  it('reads no likes on somebody else’s profile', async () => {
    const get = vi.spyOn(api, 'get')
    const user = userEvent.setup()
    renderProfile(WATER_ID)
    await user.click(await screen.findByRole('tab', { name: 'Likes' }))
    expect(screen.getByTestId('profile-likes-private')).toBeInTheDocument()
    expect(screen.queryByTestId('profile-load-older')).not.toBeInTheDocument()
    expect(get.mock.calls.some(([url]) => url === '/feed')).toBe(false)
  })
})

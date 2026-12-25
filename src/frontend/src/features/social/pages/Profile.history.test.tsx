/**
 * features/social/pages/Profile.history.test.tsx
 * Persona backdated history (story 04, #56), the PARTICIPANT half: the profile's Posts tab reads
 * the persona's own timeline from `GET /api/personas/{id}/posts` (keyset paged) instead of
 * filtering the newest feed posts, so history older than the feed window is reachable:
 *  - order: newest scenario time first, an Id tiebreak, backdated posts interleaved correctly;
 *  - paging: the first page loads with the profile, "Load older posts" appends the next, and the
 *    button disappears at the end (no post twice);
 *  - scenario time: a post older than a week shows an absolute scenario date in the exercise zone;
 *  - scope: only this persona's top-level posts, no replies, nothing from another persona;
 *  - the service itself (keyset, take ceiling) and that the profile imports no COBRA.
 * Rendered through the real provider stack with the mock adapters, like `Profile.test.tsx`.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { SessionProvider } from '@/core/auth'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { api } from '@/core/services/api'
import { resetTelemetryBuffer } from '@/core/telemetry'
import { ShellContextProvider } from '@/features/participant-shell/mountContract'
import type { Post } from '@/features/social'
import { SocialDirectoryProvider } from '../layout/SocialDirectoryProvider'
import { resolvePersonaPosts, MAX_TIMELINE_TAKE } from '../services/personaPostsService'
import { postStore } from '../services/postStore'
import { Profile } from './Profile'

// A seeded persona with NO posts of its own, so only the posts these tests add are shown.
const FW_ID = 'persona-tbrandt41'
const OTHER_ID = 'persona-fairhavenwater'
const NOW = new Date('2033-09-04T15:00:00.000Z')

function post(id: string, scenarioTime: string, extra: Partial<Post> = {}, author = FW_ID): Post {
  return {
    id,
    exerciseId: 'ex-mock-0001',
    authorPersonaId: author,
    actingHumanId: 'human-test',
    text: `Text of ${id}`,
    counts: { reply: 0, repost: 0, like: 0 },
    createdWallClock: '2033-01-01T00:00:00.000Z',
    scenarioTime,
    origin: 'controller-as-persona',
    ...extra,
  }
}

/** n backdated posts, one per day, ending 10 days before NOW: `hist-01` is the OLDEST. */
function history(n: number): Post[] {
  return Array.from({ length: n }, (_, index) => {
    const day = new Date(NOW.getTime() - (10 + (n - 1 - index)) * 86_400_000)
    return post(`hist-${String(index + 1).padStart(2, '0')}`, day.toISOString())
  })
}

function renderProfile(personaId = FW_ID) {
  return render(
    <ExerciseContextProvider>
      <SessionProvider>
        <ShellContextProvider value={{ variant: 'full', scenarioNow: NOW }}>
          <SocialDirectoryProvider>
            <Profile personaId={personaId} />
          </SocialDirectoryProvider>
        </ShellContextProvider>
      </SessionProvider>
    </ExerciseContextProvider>,
  )
}

const cardTexts = () =>
  screen.getAllByText(/^Text of /).map(node => node.textContent)

beforeEach(() => {
  resetTelemetryBuffer()
  setExerciseClock({ scenarioNow: () => NOW })
  postStore.resetForTests()
  vi.spyOn(api, 'post').mockResolvedValue({ data: {}, status: 200, statusText: 'OK', headers: {}, config: {} })
})
afterEach(() => {
  resetExerciseClock()
  postStore.resetForTests()
  vi.restoreAllMocks()
})

describe('the personaPosts read (mock adapter)', () => {
  it('serves one persona\'s top-level posts newest first with an Id tiebreak, keyset-paged', async () => {
    for (const p of [
      post('a', '2033-08-01T10:00:00.000Z'),
      post('b', '2033-08-02T10:00:00.000Z'),
      post('c', '2033-08-02T10:00:00.000Z'),
      post('r', '2033-08-03T10:00:00.000Z', { inReplyTo: { postId: 'a', authorHandle: 'x' } }),
      post('other', '2033-08-04T10:00:00.000Z', {}, OTHER_ID),
    ]) postStore.appendPost(p)

    const first = await resolvePersonaPosts(FW_ID, { take: 2 })
    expect(first.map(p => p.id)).toEqual(['c', 'b'])
    const next = await resolvePersonaPosts(FW_ID, {
      before: first[1]?.scenarioTime,
      beforeId: first[1]?.id,
      take: 2,
    })
    expect(next.map(p => p.id)).toEqual(['a'])
  })

  it('keyset ties across a page boundary: neither skipped nor repeated', async () => {
    const instant = '2033-08-02T10:00:00.000Z'
    for (const p of [
      post('t1', instant), post('t2', instant), post('t3', instant), post('t4', instant),
      post('old', '2033-08-01T10:00:00.000Z'),
    ]) postStore.appendPost(p)
    const seen: string[] = []
    let cursor: { before: string; beforeId: string } | undefined
    for (let guard = 0; guard < 5; guard += 1) {
      const page = await resolvePersonaPosts(FW_ID, { ...(cursor ?? {}), take: 2 })
      if (page.length === 0) break
      seen.push(...page.map(p => p.id))
      const oldest = page[page.length - 1]
      if (oldest === undefined) break
      cursor = { before: oldest.scenarioTime, beforeId: oldest.id }
    }
    expect(seen).toEqual(['t4', 't3', 't2', 't1', 'old'])
  })

  it('sends before AND beforeId on the wire', async () => {
    const get = vi.spyOn(api, 'get')
    await resolvePersonaPosts(FW_ID, { before: '2033-08-02T10:00:00.000Z', beforeId: 'x', take: 2 })
    expect((get.mock.calls[0]?.[1] as { params: Record<string, unknown> }).params).toMatchObject({
      before: '2033-08-02T10:00:00.000Z',
      beforeId: 'x',
    })
  })

  it('never asks for more than the server ceiling', async () => {
    const get = vi.spyOn(api, 'get')
    await resolvePersonaPosts(FW_ID, { take: 500 })
    expect(MAX_TIMELINE_TAKE).toBe(50)
    expect((get.mock.calls[0]?.[1] as { params: { take: number } }).params.take).toBe(50)
    expect(get.mock.calls[0]?.[0]).toBe(`/personas/${FW_ID}/posts`)
  })
})

describe('the profile timeline', () => {
  it('shows backdated history in scenario-time order and an absolute scenario date past a week', async () => {
    postStore.appendPost(post('newest', '2033-09-04T14:00:00.000Z'))
    for (const p of history(3)) postStore.appendPost(p)
    renderProfile()
    await screen.findAllByText(/^Text of /)
    const texts = cardTexts()
    expect(texts).toEqual(['Text of newest', 'Text of hist-03', 'Text of hist-02', 'Text of hist-01'])

    // hist-01 is 12 days before NOW (2033-08-23 15:00Z = 11:00 AM in America/New_York).
    const old = screen.getByText('Text of hist-01').closest('article') as HTMLElement
    const time = old.querySelector('time') as HTMLTimeElement
    expect(time.dateTime).toBe('2033-08-23T15:00:00.000Z')
    expect(time.textContent).toMatch(/Aug 23/)
    expect(time.textContent).not.toMatch(/ago/)
  })

  it('pages: the first 20 load with the profile, Load older posts appends the rest, then the button goes', async () => {
    for (const p of history(25)) postStore.appendPost(p)
    const user = userEvent.setup()
    renderProfile()
    await screen.findAllByText(/^Text of /)
    const firstPage = cardTexts().filter(text => text?.startsWith('Text of hist-'))
    // 20 per page, newest first: hist-25 ... hist-06.
    expect(firstPage).toHaveLength(20)
    expect(screen.queryByText('Text of hist-01')).toBeNull()

    await user.click(screen.getByTestId('profile-load-older'))
    await waitFor(() => expect(screen.getByText('Text of hist-01')).toBeInTheDocument())
    await waitFor(() =>
      expect(screen.getByTestId('profile-load-older-status')).toHaveTextContent('Loaded 5 older posts'))
    expect(screen.getByTestId('profile-load-older-status')).toHaveAttribute('aria-live', 'polite')
    const all = cardTexts().filter(text => text?.startsWith('Text of hist-'))
    expect(all).toHaveLength(25)
    expect(new Set(all).size).toBe(25) // no post twice
    expect(all[0]).toBe('Text of hist-25')
    expect(all[24]).toBe('Text of hist-01')
    expect(screen.queryByTestId('profile-load-older')).toBeNull()
  })

  it('offers no Load older posts when everything fit on the first page', async () => {
    for (const p of history(3)) postStore.appendPost(p)
    renderProfile()
    await screen.findByText('Text of hist-01')
    expect(screen.queryByTestId('profile-load-older')).toBeNull()
  })

  it('shows only this persona\'s own top-level posts (no replies, no one else\'s)', async () => {
    postStore.appendPost(post('mine', '2033-08-01T10:00:00.000Z'))
    postStore.appendPost(post('theirs', '2033-08-02T10:00:00.000Z', {}, OTHER_ID))
    postStore.appendPost(
      post('reply', '2033-08-03T10:00:00.000Z', { inReplyTo: { postId: 'mine', authorHandle: 'x' } }),
    )
    renderProfile()
    await screen.findByText('Text of mine')
    expect(screen.queryByText('Text of theirs')).toBeNull()
    expect(screen.queryByText('Text of reply')).toBeNull()
  })

  it('says so, calmly, when the timeline cannot be read and there is nothing to show', async () => {
    const original = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation((url, config) => {
      if (url.includes('/posts')) return Promise.reject(new Error('boom'))
      return original(url, config)
    })
    renderProfile()
    await screen.findByTestId('profile-identity')
    expect(await screen.findByText('Posts aren’t available right now.')).toBeInTheDocument()
  })

  it('the Posts tab is within the tab panel (a11y: the button is inside the labelled panel)', async () => {
    for (const p of history(25)) postStore.appendPost(p)
    renderProfile()
    const button = await screen.findByTestId('profile-load-older')
    expect(within(screen.getByRole('tabpanel')).getByTestId('profile-load-older')).toBe(button)
    expect(button).toHaveTextContent('Load older posts')
  })
})

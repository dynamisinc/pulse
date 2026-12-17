/**
 * features/social/components/post/PostCard.linkCard.test.tsx
 * ---------------------------------------------------------------------------
 * An outlet's paired post inside the real `<PostCard>` (channels-foundation
 * story 18, Gate-1 M-2): the card is drawn and the raw permalink line under the
 * lead is hidden; the lead stays. Without a card the text is shown as written.
 */
import type { ReactNode } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { SessionProvider } from '@/core/auth'
import { personaById, personaIdForHandle } from '@/features/personas'
import { SocialNavigationProvider } from '../../layout/SocialNavigationProvider'
import { PostCard } from './PostCard'
import type { PostView } from './types'

const PERMALINK = '/news/newsline-7/bridge-closed'

function author() {
  const persona = personaById(personaIdForHandle('FulcoEM'))
  if (persona === undefined) throw new Error('fixture missing seeded persona')
  return persona
}

function buildPost(overrides: Partial<PostView> = {}): PostView {
  return {
    id: 'post-paired-1',
    author: author(),
    text: `Bridge closed after overnight flooding\n${PERMALINK}`,
    counts: { reply: 0, repost: 0, like: 0 },
    scenarioTime: '2033-09-04T13:00:00Z',
    ...overrides,
  }
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

function Providers({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <ExerciseContextProvider>
        <SessionProvider>
          <MemoryRouter initialEntries={['/home']}>
            <SocialNavigationProvider>{children}</SocialNavigationProvider>
          </MemoryRouter>
        </SessionProvider>
      </ExerciseContextProvider>
    </QueryClientProvider>
  )
}

async function renderCard(post: PostView) {
  render(
    <Providers>
      <PostCard post={post} />
    </Providers>,
  )
  await waitFor(() => expect(screen.getByTestId('post-card')).toBeInTheDocument())
}

describe('PostCard — a paired post with its link card', () => {
  it('draws the card and hides the permalink line, keeping the lead', async () => {
    await renderCard(buildPost({
      linkPreview: { title: 'Bridge closed after overnight flooding', domain: 'Newsline 7', permalink: PERMALINK },
    }))

    const card = screen.getByTestId('post-link-preview')
    expect(card).toHaveAttribute('href', PERMALINK)
    expect(screen.queryByText(PERMALINK, { exact: false })).not.toBeInTheDocument()
    expect(screen.getAllByText('Bridge closed after overnight flooding').length).toBeGreaterThanOrEqual(1)
  })

  it('shows the text as written when there is no card', async () => {
    await renderCard(buildPost())

    expect(screen.queryByTestId('post-link-preview')).not.toBeInTheDocument()
    expect(screen.getByText(PERMALINK, { exact: false })).toBeInTheDocument()
  })
})

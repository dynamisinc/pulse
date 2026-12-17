/**
 * features/social/components/post/PostLinkCard.link.test.tsx
 * ---------------------------------------------------------------------------
 * The link card's ONE link (channels-foundation story 18, Gate-1 M-2). A server
 * card carries the shared item's participant permalink: in the channel's browser
 * host the whole card is one accessible link to it (title and source as its
 * name), navigating through the channel's adapter. In the staff preview's memory
 * host, outside the channel, or without a permalink, the card stays inert.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import type { PostLinkPreview } from '../../types/post'
import {
  MemorySocialNavigationProvider,
  SocialNavigationProvider,
} from '../../layout/SocialNavigationProvider'
import { RouterProbe } from '../../layout/RouterProbe.testUtils'
import { PostLinkCard } from './PostLinkCard'

const CARD: PostLinkPreview = {
  title: 'Bridge closed after overnight flooding',
  domain: 'Newsline 7',
  permalink: '/news/newsline-7/bridge-closed',
}

function renderInBrowserHost(linkPreview: PostLinkPreview) {
  return render(
    <MemoryRouter initialEntries={['/home']}>
      <SocialNavigationProvider>
        <PostLinkCard linkPreview={linkPreview} />
      </SocialNavigationProvider>
      <RouterProbe />
    </MemoryRouter>,
  )
}

describe('PostLinkCard — the permalink link', () => {
  it('is one link to the permalink, named by its title and source', () => {
    renderInBrowserHost(CARD)

    const links = screen.getAllByRole('link')
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveAttribute('href', '/news/newsline-7/bridge-closed')
    expect(links[0]).toHaveAccessibleName('Bridge closed after overnight flooding Newsline 7')
    expect(links[0]).toHaveAttribute('data-testid', 'post-link-preview')
  })

  it('navigates through the channel adapter on a plain click', () => {
    renderInBrowserHost(CARD)

    fireEvent.click(screen.getByRole('link'))

    expect(screen.getByTestId('router-location')).toHaveTextContent('/news/newsline-7/bridge-closed')
  })

  it('stays inert in the staff preview (memory host), so the staff address bar never moves', () => {
    render(
      <MemoryRouter initialEntries={['/staff/console']}>
        <MemorySocialNavigationProvider>
          <PostLinkCard linkPreview={CARD} />
        </MemorySocialNavigationProvider>
        <RouterProbe />
      </MemoryRouter>,
    )

    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getByTestId('post-link-preview')).toHaveTextContent('Bridge closed after overnight flooding')
  })

  it('stays inert outside the channel and without a permalink', () => {
    const { unmount } = render(<PostLinkCard linkPreview={CARD} />)
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    unmount()

    renderInBrowserHost({ title: CARD.title, domain: CARD.domain })
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it.each([
    'https://example.org/news/a/b',
    '//evil.example.net/news/a/b',
    'javascript:alert(1)',
    '/news/a',
  ])('never links to a permalink that is not an in-sim route: %j', permalink => {
    renderInBrowserHost({ ...CARD, permalink })
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })
})

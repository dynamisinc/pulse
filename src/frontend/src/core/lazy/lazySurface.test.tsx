import { Component, type ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lazySurface } from './lazySurface'

const states = {
  Loading: () => <p>loading</p>,
  Failed: ({ onRetry }: { onRetry: () => void }) => <button onClick={onRetry}>retry</button>,
}
const Console = () => <p>console</p>

class Outer extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? <p>outer boundary</p> : this.props.children
  }
}

describe('lazySurface', () => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // Offline: a failed load is reported, not answered with a page reload.
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  })
  afterEach(() => vi.restoreAllMocks())

  it('shows the loading state, then the surface', async () => {
    const Surface = lazySurface(() => Promise.resolve(Console), states)
    render(<Surface />)
    expect(screen.getByText('loading')).toBeInTheDocument()
    expect(await screen.findByText('console')).toBeInTheDocument()
  })

  it('shows no loading state for a surface that was preloaded, and fetches it once', async () => {
    const load = vi.fn(() => Promise.resolve(Console))
    const Surface = lazySurface(load, states)
    await Surface.preload()
    render(<Surface />)
    expect(screen.getByText('console')).toBeInTheDocument()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('handles a failed load itself (never the fail-closed boundary above), and retries', async () => {
    const load = vi.fn<() => Promise<typeof Console>>()
      .mockRejectedValueOnce(new Error('404'))
      .mockResolvedValue(Console)
    const Surface = lazySurface(load, states)
    render(<Outer><Surface /></Outer>)
    await userEvent.click(await screen.findByRole('button', { name: 'retry' }))
    expect(await screen.findByText('console')).toBeInTheDocument()
    expect(screen.queryByText('outer boundary')).not.toBeInTheDocument()
  })

  it('leaves an error the surface itself throws to the boundary above', async () => {
    const Broken = () => {
      throw new Error('unresolved session')
    }
    const Surface = lazySurface(() => Promise.resolve(Broken), states)
    render(<Outer><Surface /></Outer>)
    expect(await screen.findByText('outer boundary')).toBeInTheDocument()
  })

  it('swallows a failed preload', async () => {
    const Surface = lazySurface(() => Promise.reject(new Error('404')), states)
    await expect(Surface.preload()).resolves.toBeUndefined()
  })
})

/**
 * `DeskAnnouncer`: it keeps no sentence while a page speaks for the desk.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DeskAnnouncer } from './DeskAnnouncer'

describe('DeskAnnouncer', () => {
  it('comes back empty after a page has had the desk\u2019s region', () => {
    const view = render(<DeskAnnouncer arrivals={0} sink={null} />)
    view.rerender(<DeskAnnouncer arrivals={1} sink={null} />)
    expect(screen.getByTestId('desk-announcer').textContent).toContain('1 new release to approve')

    view.rerender(<DeskAnnouncer arrivals={1} sink={{ announce: vi.fn() }} />)
    expect(screen.queryByTestId('desk-announcer')).toBeNull()

    view.rerender(<DeskAnnouncer arrivals={1} sink={null} />)
    expect(screen.getByTestId('desk-announcer').textContent).toBe('')
  })
})

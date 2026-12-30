/** The report's Reserve section (#681): fired and unused items, labelled in words. */
import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { ReserveInjectTable } from './ReserveInjectTable'

describe('ReserveInjectTable', () => {
  it('labels each item Reserve (fired) or Reserve (unused)', () => {
    render(
      <ReserveInjectTable
        rows={[
          { ref: '12', title: 'Reporter calls', firedAt: '2026-10-15 11:05' },
          { ref: null, title: 'Second rumor', firedAt: null },
        ]}
      />,
    )
    const [, fired, unused] = within(screen.getByRole('table')).getAllByRole('row')
    expect(fired).toHaveTextContent('#12 Reporter calls')
    expect(fired).toHaveTextContent('Reserve (fired)')
    expect(fired).toHaveTextContent('11:05')
    expect(unused).toHaveTextContent('Second rumor')
    expect(unused).toHaveTextContent('Reserve (unused)')
  })

  it('prints nothing when the exercise had no Reserve items', () => {
    const { container } = render(<ReserveInjectTable rows={[]} />)
    expect(container).toBeEmptyDOMElement()
  })
})

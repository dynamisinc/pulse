/**
 * features/personaLibrary/components/CastEditorDialog.a11y.test.tsx
 * Story 02 review folds on the cast editor: (1) a parent refetch that hands the dialog a NEW cast
 * object of the same id must not overwrite unsaved edits; (2) moving a member to the first / last
 * place disables the pressed button, so focus moves to the sibling move button.
 */
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeProvider } from '@mui/material/styles'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import { resetMockCasts } from '../services/castMock'
import { listCasts } from '../services/castService'
import { resetMockTemplates } from '../services/templateMock'
import { CastEditorDialog } from './CastEditorDialog'

beforeEach(() => {
  resetMockTemplates()
  resetMockCasts()
})

const tree = (cast: Awaited<ReturnType<typeof listCasts>>[number]) => (
  <ThemeProvider theme={cobraTheme}>
    <CastEditorDialog cast={cast} onClose={vi.fn()} onSaved={vi.fn()} />
  </ThemeProvider>
)

const order = (dialog: HTMLElement) =>
  within(dialog).getAllByTestId(/^cast-member-tmpl-/).map(item => item.getAttribute('data-testid'))

describe('CastEditorDialog', () => {
  it('keeps an unsaved reorder when the parent passes a new cast object of the same id', async () => {
    const user = userEvent.setup()
    const [cast] = await listCasts()
    if (cast === undefined) throw new Error('mock cast missing')
    const { rerender } = render(tree(cast))
    const dialog = await screen.findByRole('dialog')
    await within(dialog).findAllByTestId(/^cast-member-tmpl-/)
    const before = order(dialog)
    const second = before[1]?.replace('cast-member-', '') ?? ''
    await user.click(within(dialog).getByTestId(`cast-up-${second}`))
    const reordered = order(dialog)
    expect(reordered[0]).toBe(before[1])

    rerender(tree({ ...cast }))
    expect(order(await screen.findByRole('dialog'))).toEqual(reordered)
  })

  it('moves focus to the sibling button when the pressed move button becomes disabled', async () => {
    const user = userEvent.setup()
    const [cast] = await listCasts()
    if (cast === undefined) throw new Error('mock cast missing')
    render(tree(cast))
    const dialog = await screen.findByRole('dialog')
    const members = await within(dialog).findAllByTestId(/^cast-member-tmpl-/)
    const second = members[1]?.getAttribute('data-testid')?.replace('cast-member-', '') ?? ''
    await user.click(within(dialog).getByTestId(`cast-up-${second}`))
    expect(within(dialog).getByTestId(`cast-up-${second}`)).toBeDisabled()
    expect(within(dialog).getByTestId(`cast-down-${second}`)).toHaveFocus()

    const down = () => within(dialog).getByTestId(`cast-down-${second}`)
    while (!(down() as HTMLButtonElement).disabled) await user.click(down())
    expect(within(dialog).getByTestId(`cast-up-${second}`)).toHaveFocus()
  })
})

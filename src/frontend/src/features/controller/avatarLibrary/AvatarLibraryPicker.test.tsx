/**
 * features/controller/avatarLibrary/AvatarLibraryPicker.test.tsx
 * The staff avatar-library picker (persona-management story 05, #57) through the real
 * `useAvatarLibrary` in MOCK mode: a tab per persona type with the persona's own type first; each
 * tile's accessible name is its label; click and keyboard (roving tabindex, arrows, Home / End,
 * Space / Enter) call `onSelect`; the selected tile says "Selected" in words; busy, loading,
 * error (with Retry) and empty states are all in words.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeProvider } from '@mui/material/styles'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import * as service from './avatarLibraryService'
import { AvatarLibraryPicker, type AvatarLibraryPickerProps } from './AvatarLibraryPicker'

afterEach(() => vi.restoreAllMocks())

function renderPicker(props: Partial<AvatarLibraryPickerProps> = {}) {
  const onSelect = props.onSelect ?? vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const utils = render(
    <ThemeProvider theme={cobraTheme}>
      <QueryClientProvider client={client}>
        <AvatarLibraryPicker {...props} onSelect={onSelect} />
      </QueryClientProvider>
    </ThemeProvider>,
  )
  return { ...utils, onSelect }
}

const tabNames = () => screen.getAllByRole('tab').map(tab => tab.textContent)

describe('tabs', () => {
  it('lists every type that has images, the persona\'s own type first and open', async () => {
    renderPicker({ personaType: 'agency' })
    await screen.findByRole('listbox', { name: 'Agency avatars' })
    expect(tabNames()[0]).toBe('Agency')
    expect(screen.getByRole('tab', { name: 'Agency' })).toHaveAttribute('aria-selected', 'true')
    expect(tabNames()).toHaveLength(7)
  })

  it('uses the canonical order when no type is given, and opens the first', async () => {
    renderPicker()
    await screen.findByRole('listbox')
    expect(screen.getAllByRole('tab')[0]).toHaveAttribute('aria-selected', 'true')
  })

  it('switches tabs by click and with Arrow / Home / End keys', async () => {
    const user = userEvent.setup()
    renderPicker({ personaType: 'citizen' })
    await screen.findByRole('listbox', { name: 'Citizen avatars' })
    const tabs = screen.getAllByRole('tab')
    tabs[0]?.focus()
    await user.keyboard('{ArrowRight}')
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true')
    expect(tabs[1]).toHaveFocus()
    await user.keyboard('{End}')
    expect(tabs[tabs.length - 1]).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{Home}')
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{ArrowLeft}')
    expect(tabs[tabs.length - 1]).toHaveAttribute('aria-selected', 'true')
    await user.click(screen.getByRole('tab', { name: 'Business' }))
    expect(await screen.findByRole('listbox', { name: 'Business avatars' })).toBeInTheDocument()
  })

  it('activates the tab on arrow navigation (automatic activation): the panel follows focus', async () => {
    const user = userEvent.setup()
    renderPicker({ personaType: 'citizen' })
    await screen.findByRole('listbox', { name: 'Citizen avatars' })
    const tabs = screen.getAllByRole('tab')
    tabs[0]?.focus()
    await user.keyboard('{ArrowRight}')
    const next = tabs[1]
    expect(next).toHaveFocus()
    expect(next).toHaveAttribute('aria-selected', 'true')
    expect(tabs[0]).toHaveAttribute('aria-selected', 'false')
    expect(next).toHaveAttribute('tabindex', '0')
    expect(tabs[0]).toHaveAttribute('tabindex', '-1')
    const panel = screen.getByRole('tabpanel')
    expect(panel).toHaveAttribute('aria-labelledby', next?.id)
    expect(within(panel).getByRole('listbox')).toHaveAccessibleName(`${next?.textContent} avatars`)
  })
})

describe('tiles', () => {
  it('names each tile by its label, with 8 citizens', async () => {
    renderPicker({ personaType: 'citizen' })
    const grid = await screen.findByTestId('avatar-library-grid')
    expect(within(grid).getAllByRole('option')).toHaveLength(8)
    expect(within(grid).getByRole('option', { name: 'Curly hair, teal top' })).toBeInTheDocument()
  })

  it('selects by click', async () => {
    const user = userEvent.setup()
    const { onSelect } = renderPicker({ personaType: 'citizen' })
    await user.click(await screen.findByRole('option', { name: 'Curly hair, teal top' }))
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'citizen/citizen-curly-teal', label: 'Curly hair, teal top' }),
    )
  })

  it('is one tab stop; arrows, Home and End move; Space and Enter select', async () => {
    const user = userEvent.setup()
    const { onSelect } = renderPicker({ personaType: 'citizen' })
    await screen.findByTestId('avatar-library-grid')
    const tiles = screen.getAllByRole('option')
    expect(tiles.filter(tile => tile.tabIndex === 0)).toHaveLength(1)
    tiles[0]?.focus()
    await user.keyboard('{ArrowRight}')
    expect(tiles[1]).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(tiles[5]).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(tiles[1]).toHaveFocus()
    await user.keyboard('{End}')
    expect(tiles[tiles.length - 1]).toHaveFocus()
    await user.keyboard('{Home}')
    expect(tiles[0]).toHaveFocus()
    await user.keyboard('{Enter}')
    await user.keyboard('{ArrowRight} ')
    expect(onSelect).toHaveBeenCalledTimes(2)
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: tiles[1]?.getAttribute('data-avatar-id') }))
  })

  it('says "Selected" in words on the chosen tile and in the status line', async () => {
    renderPicker({ personaType: 'citizen', selectedId: 'citizen/citizen-curly-teal' })
    const tile = await screen.findByRole('option', { name: 'Curly hair, teal top' })
    expect(tile).toHaveAttribute('aria-selected', 'true')
    expect(within(tile).getByTestId('avatar-tile-selected')).toHaveTextContent('Selected')
    expect(screen.getByTestId('avatar-library-status'))
      .toHaveTextContent('Selected: Curly hair, teal top')
  })

  it('freezes the tiles and says so while busy', async () => {
    const user = userEvent.setup()
    const { onSelect } = renderPicker({ personaType: 'citizen', busy: true })
    await user.click(await screen.findByRole('option', { name: 'Curly hair, teal top' }))
    expect(onSelect).not.toHaveBeenCalled()
    expect(screen.getByTestId('avatar-library-status')).toHaveTextContent('Adding the avatar...')
  })
})

describe('states in words', () => {
  it('says it is loading', () => {
    renderPicker()
    expect(screen.getByTestId('avatar-library-loading')).toHaveTextContent('Loading the avatar library')
  })

  it('says it could not load, and Retry loads it', async () => {
    const user = userEvent.setup()
    const spy = vi.spyOn(service, 'listAvatarLibrary').mockRejectedValueOnce(new Error('offline'))
    renderPicker({ personaType: 'citizen' })
    expect(await screen.findByRole('alert')).toHaveTextContent('The avatar library could not be loaded.')
    spy.mockRestore()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByRole('listbox')).toBeInTheDocument())
  })

  it('says the library is empty', async () => {
    vi.spyOn(service, 'listAvatarLibrary').mockResolvedValueOnce([])
    renderPicker()
    expect(await screen.findByTestId('avatar-library-empty')).toHaveTextContent('The avatar library is empty')
    expect(screen.queryByRole('tab')).not.toBeInTheDocument()
  })
})

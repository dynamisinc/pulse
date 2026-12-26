/**
 * features/controller/console/personaDockHost.test.tsx
 * ---------------------------------------------------------------------------
 * Story 01 (console-shell) — RTL coverage for the persona-dock host mount slot
 * (AC "Persona-dock host", NFR-001):
 *
 *  - Renders nothing when closed; a labelled `role="region"` flyout when open.
 *  - Empty of persona content by default — shows a neutral placeholder (the
 *    seam persona-operation fills at integration).
 *  - Renders the `slots` (picker/composer/context panel) when provided; the
 *    placeholder disappears.
 *  - Keyboard-operable: Esc closes; focus returns to the opener on close.
 */
import { useState, type ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ThemeProvider } from '@mui/material/styles'
import { cobraTheme } from '@/theme/cobraTheme'
// Component from the `.tsx` (explicit extension — a bare specifier resolves to
// the sibling `.ts`); the slot type from the `.ts`.
import { PersonaDockHost } from './personaDockHost.tsx'
import type { PersonaDockSlots } from './personaDockHost'
import { AttachmentTray } from '../media/AttachmentTray'
import type { UseAttachmentTrayResult } from '../media/useAttachmentTray'

function renderWithTheme(ui: ReactNode) {
  return render(<ThemeProvider theme={cobraTheme}>{ui}</ThemeProvider>)
}

function DockHarness({ slots }: { slots?: PersonaDockSlots }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" data-testid="trigger" onClick={() => setOpen(true)}>
        Open dock
      </button>
      <PersonaDockHost open={open} onClose={() => setOpen(false)} slots={slots} />
    </>
  )
}

describe('PersonaDockHost', () => {
  it('renders nothing when closed', () => {
    renderWithTheme(<PersonaDockHost open={false} onClose={vi.fn()} />)
    expect(screen.queryByTestId('persona-dock-host')).not.toBeInTheDocument()
  })

  it('renders a labelled region with a placeholder when open and empty', () => {
    renderWithTheme(<PersonaDockHost open onClose={vi.fn()} />)
    expect(screen.getByRole('region', { name: /post as persona/i })).toBeInTheDocument()
    expect(screen.getByTestId('persona-dock-placeholder')).toBeInTheDocument()
  })

  it('renders the persona-operation slots when provided (no placeholder)', () => {
    renderWithTheme(
      <PersonaDockHost
        open
        onClose={vi.fn()}
        slots={{ composer: <div data-testid="composer-slot">composer</div> }}
      />,
    )
    expect(screen.getByTestId('composer-slot')).toBeInTheDocument()
    expect(screen.queryByTestId('persona-dock-placeholder')).not.toBeInTheDocument()
  })

  it('closes on Esc and returns focus to the opener', async () => {
    const user = userEvent.setup()
    renderWithTheme(<DockHarness />)

    const trigger = screen.getByTestId('trigger')
    await user.click(trigger)
    expect(screen.getByTestId('persona-dock-host')).toBeInTheDocument()

    await user.keyboard('{Escape}')

    expect(screen.queryByTestId('persona-dock-host')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('asks before Esc or Close throws a typed post away', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithTheme(
      <PersonaDockHost open onClose={onClose} slots={{ composer: <textarea aria-label="Post" /> }} />,
    )
    await user.type(screen.getByLabelText('Post'), 'half a thought')
    await user.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Keep writing' }))
    expect(screen.getByLabelText('Post')).toHaveValue('half a thought')
    await user.click(screen.getByRole('button', { name: 'Close post-as-persona panel' }))
    await user.click(await screen.findByRole('button', { name: 'Discard' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('asks before Esc throws attached media away, even with no text', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const tray = {
      items: [
        { key: 'a', source: 'library', kind: 'image', name: 'bridge.jpg', status: 'ready', alt: '' },
      ],
      attachError: undefined,
    } as unknown as UseAttachmentTrayResult
    renderWithTheme(
      <PersonaDockHost open onClose={onClose} slots={{ composer: <AttachmentTray tray={tray} /> }} />,
    )
    await user.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
    await user.click(await screen.findByRole('button', { name: 'Discard' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('moves focus to the close button on open (keyboard users land inside, no pointer required)', async () => {
    // TESTER-added: the module header promises "On open, focus moves to the
    // close button" as part of the NFR-001 keyboard-operability contract, but
    // no existing test observes it — only the round-trip back to the opener
    // on close. A regression that drops the open-time `.focus()` call (while
    // leaving the close-time restore intact) would pass every other test here
    // but fail this one.
    const user = userEvent.setup()
    renderWithTheme(<DockHarness />)

    await user.click(screen.getByTestId('trigger'))

    expect(screen.getByRole('button', { name: 'Close post-as-persona panel' })).toHaveFocus()
  })

  it('moves focus to the post text when a composer is mounted, and never shrinks a slot', async () => {
    const user = userEvent.setup()
    renderWithTheme(
      <DockHarness
        slots={{ composer: <textarea aria-label="Post as" />, contextPanel: <p>context</p> }}
      />,
    )

    await user.click(screen.getByTestId('trigger'))

    const field = screen.getByLabelText('Post as')
    expect(field).toHaveFocus()
    // Space writes; it must not press Close.
    await user.keyboard('a b')
    expect(screen.getByLabelText('Post as')).toHaveValue('a b')
    // The composer leads, and the reference panel keeps its full height below it.
    const context = screen.getByText('context')
    expect(field.compareDocumentPosition(context) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(getComputedStyle(context).flexShrink).toBe('0')
  })
})

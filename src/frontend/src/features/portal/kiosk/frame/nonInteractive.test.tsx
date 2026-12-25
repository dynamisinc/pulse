/**
 * Story 18 (#782): what `useNonInteractive` puts back, and what it leaves alone (the shell's
 * pause, EndEx and break-fiction overlays, which must render over the display).
 */
import { useRef, useState } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OverlayLayer } from '@/features/participant-shell/components/OverlayLayer/OverlayLayer'
import { useOverlayState } from '@/features/participant-shell/components/OverlayLayer/overlayState'
import type {
  OverlayRegister,
  OverlayStateKind,
} from '@/features/participant-shell/components/OverlayLayer/types'
import { createAttributeLog, useNonInteractive } from './useNonInteractive'

vi.mock('@/features/participant-shell/components/OverlayLayer/overlayState', async original => ({
  ...(await original<object>()),
  useOverlayState: vi.fn(),
}))
vi.mock('@/features/participant-shell/chromeConfig', async original => ({
  ...(await original<object>()),
  useChromeConfig: () => ({ enabled: true }),
}))
vi.mock('@/core/exerciseContext', async original => ({
  ...(await original<object>()),
  useExerciseContext: () => ({ exerciseId: 'ex-1', timeZone: 'America/New_York' }),
}))

afterEach(() => vi.clearAllMocks())

describe('the attribute log', () => {
  it('keeps one entry per attribute and restores the latest value', () => {
    const link = document.body.appendChild(document.createElement('a'))
    const log = createAttributeLog()
    for (let turn = 0; turn < 100; turn += 1) {
      link.setAttribute('href', `/alert/${turn}`)
      log.change(link, 'href', null)
    }
    expect(log.size()).toBe(1)
    log.restore()
    expect(link).toHaveAttribute('href', '/alert/99')
    link.remove()
  })

  it('forgets and does not touch elements that have left the document', () => {
    const gone = document.body.appendChild(document.createElement('a'))
    const log = createAttributeLog()
    gone.setAttribute('href', '/x')
    log.change(gone, 'href', null)
    gone.remove()
    log.restore()
    expect(gone).not.toHaveAttribute('href')
    gone.setAttribute('href', '/x')
    log.change(gone, 'href', null)
    log.prune()
    expect(log.size()).toBe(0)
  })
})

describe('the hook', () => {
  function Harness({ framed }: { readonly framed: boolean }) {
    return (
      <div data-testid="pulse-shell-root">
        <div data-testid="pulse-alert-bar"><a href="/alerts" data-testid="details">Details</a></div>
        {framed && <Frame />}
        <OverlayLayer />
      </div>
    )
  }
  function Frame() {
    const ref = useRef<HTMLDivElement>(null)
    const [editable, setEditable] = useState(false)
    useNonInteractive(ref)
    return (
      <div ref={ref} data-testid="frame">
        <button type="button">content control</button>
        <p data-testid="note" contentEditable={editable} suppressContentEditableWarning>note</p>
        <span data-testid="arm" onClick={() => setEditable(true)} />
      </div>
    )
  }
  const overlay = (state: OverlayStateKind, register: OverlayRegister) =>
    vi.mocked(useOverlayState).mockReturnValue(
      { state, register, message: 'Stand by.' } as ReturnType<typeof useOverlayState>,
    )

  it('restores the href React last wrote, and catches late contenteditable', async () => {
    overlay('none', 'in-fiction')
    const view = render(<Harness framed />)
    const details = screen.getByTestId('details')
    expect(details).not.toHaveAttribute('href')
    for (const href of ['/a', '/b']) {
      act(() => details.setAttribute('href', href))
      await waitFor(() => expect(details).not.toHaveAttribute('href'))
    }
    const note = screen.getByTestId('note')
    act(() => note.setAttribute('contenteditable', 'true'))
    await waitFor(() => expect(note).not.toHaveAttribute('contenteditable', 'true'))
    view.rerender(<Harness framed={false} />)
    expect(details).toHaveAttribute('href', '/b')
  })

  it.each<[string, OverlayStateKind, OverlayRegister, string]>([
    ['pause', 'pause', 'in-fiction', 'pulse-overlay-card'],
    ['EndEx', 'endex', 'out-of-fiction', 'pulse-overlay-card'],
    ['break-fiction', 'broadcast', 'out-of-fiction', 'pulse-overlay-break-fiction'],
  ])('the %s overlay renders over the frame with its controls intact', async (
    _name, state, register, testId,
  ) => {
    overlay(state, register)
    render(<Harness framed />)
    const panel = screen.getByTestId(testId)
    expect(screen.getByTestId('frame')).not.toContainElement(panel)
    // The overlays ship no control today; one added to them must stay usable.
    const control = document.createElement('a')
    control.href = '/acknowledge'
    control.tabIndex = 0
    const button = document.createElement('button')
    act(() => { panel.append(control, button) })
    await act(() => Promise.resolve())
    expect(control).toHaveAttribute('href', '/acknowledge')
    expect(control).toHaveAttribute('tabindex', '0')
    expect(button).toBeEnabled()
    expect(screen.getByRole('button', { name: 'content control', hidden: true })).toBeDisabled()
  })
})

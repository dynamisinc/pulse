/**
 * core/auth/ReconnectingState.test.tsx
 * ---------------------------------------------------------------------------
 * The "Reconnecting..." screen on its own (easy-login Gate-2 W-5): its copy per phase,
 * its controls, and the TWO-WORLDS rule that it stays neutral. `SessionProvider` mounts it
 * above both worlds, so it must import no MUI, no `@/theme/*` and no COBRA (a participant
 * route must never show COBRA), and no default MUI look. The provider-level behaviour is in
 * `session.reconnect.test.tsx`; the numbers (16 px, 44 px, contrast) in
 * `ReconnectingState.styles.test.ts`.
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReconnectingState } from './ReconnectingState'

function renderState(
  props: Partial<React.ComponentProps<typeof ReconnectingState>> = {},
) {
  const onRetry = vi.fn()
  const ui = (more: typeof props = {}) => (
    <MemoryRouter>
      <ReconnectingState
        retrying={false}
        failedRetries={0}
        onRetry={onRetry}
        signInPath="/login"
        {...props}
        {...more}
      />
    </MemoryRouter>
  )
  const utils = render(ui())
  return { ...utils, onRetry, setProps: (more: typeof props) => utils.rerender(ui(more)) }
}

describe('ReconnectingState — copy per phase', () => {
  it('first appearance: says the server could not be reached and the person is still signed in', () => {
    renderState()
    expect(screen.getByRole('heading', { level: 1, name: 'Reconnecting…' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(
      "Pulse couldn't be reached just now. You're still signed in, so there is no need to sign in again.",
    )
  })

  it('while a retry the person asked for runs: says it is trying, with a spinner icon', () => {
    const { setProps } = renderState()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    setProps({ retrying: true })
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Trying to reach Pulse…')
    expect(status.querySelector('svg[data-icon="circle-notch"]')).not.toBeNull()
  })

  it('after such a retry failed: says it is still unreachable and still signed in', () => {
    const { setProps } = renderState()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    setProps({ retrying: true })
    setProps({ failedRetries: 1 })
    expect(screen.getByRole('status')).toHaveTextContent(/still can't reach pulse/i)
    expect(screen.getByRole('status')).toHaveTextContent(/still signed in/i)
  })

  it('pairs the idle state with an icon, never colour alone', () => {
    renderState()
    expect(screen.getByRole('status').querySelector('svg[data-icon="wifi"]')).not.toBeNull()
  })
})

describe('ReconnectingState — controls', () => {
  it('Try again calls onRetry', async () => {
    const user = userEvent.setup()
    const { onRetry } = renderState()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('Try again is inert (aria-disabled) while its retry runs, and stays focusable', async () => {
    const user = userEvent.setup()
    const { onRetry, setProps } = renderState()
    const button = screen.getByRole('button', { name: 'Try again' })
    await user.click(button)
    setProps({ retrying: true })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toBeEnabled()
    await user.click(button)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('Try again during an automatic try replaces it, in case it is stuck', async () => {
    const user = userEvent.setup()
    const { onRetry } = renderState({ retrying: true })
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.getByRole('status')).toHaveTextContent('Trying to reach Pulse…')
    expect(onRetry).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('Sign in again is a real link to the given path', () => {
    renderState({ signInPath: '/somewhere' })
    expect(screen.getByRole('link', { name: 'Sign in again' })).toHaveAttribute('href', '/somewhere')
  })

  it('focuses the status region when it first appears, so it is read out', () => {
    renderState()
    expect(screen.getByRole('status')).toHaveFocus()
  })
})

describe('ReconnectingState — two worlds (neutral: no MUI, no theme, no COBRA)', () => {
  const sources = import.meta.glob('./ReconnectingState.tsx', {
    eager: true,
    query: '?raw',
    import: 'default',
  }) as Record<string, string>
  const source = sources['./ReconnectingState.tsx'] ?? ''
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

  function specifiers(text: string): string[] {
    return [
      ...text.matchAll(/import\s+(?:type\s+)?[^'"]*?from\s+['"]([^'"]+)['"]/g),
      ...text.matchAll(/import\s+['"]([^'"]+)['"]/g),
    ].map(match => match[1] ?? '')
  }

  it('scans the real file (cannot pass vacuously)', () => {
    expect(source).toContain('export function ReconnectingState')
    expect(specifiers(code)).toContain('react-router-dom')
  })

  it('imports no MUI, no @/theme, no COBRA', () => {
    for (const specifier of specifiers(code)) {
      expect(specifier).not.toMatch(/^@mui(\/|$)/)
      expect(specifier).not.toMatch(/^@\/theme(\/|$)/)
      expect(specifier).not.toMatch(/cobra/i)
      expect(specifier).not.toMatch(/styledComponents/)
    }
  })

  it('takes its icons from FontAwesome and its skin from its own CSS Module', () => {
    const imports = specifiers(code)
    expect(imports).toContain('@fortawesome/react-fontawesome')
    expect(imports).toContain('@fortawesome/free-solid-svg-icons')
    expect(imports).toContain('./ReconnectingState.module.css')
  })

  it('uses no sx prop and no raw HTML injection', () => {
    expect(code).not.toMatch(/\bsx=/)
    expect(code).not.toContain('dangerouslySetInnerHTML')
  })

  it('shows no time and logs nothing', () => {
    expect(code).not.toMatch(/\bconsole\s*\./)
    expect(code).not.toMatch(/\bDate\b|toLocale|Intl\./)
  })
})

describe('ReconnectingState — tries by itself', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('retries after 3 seconds, and waits longer after each failure', () => {
    const { onRetry } = renderState()
    vi.advanceTimersByTime(2_999)
    expect(onRetry).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onRetry).toHaveBeenCalledTimes(1)

    const second = renderState({ failedRetries: 9 })
    vi.advanceTimersByTime(14_999)
    expect(second.onRetry).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(second.onRetry).toHaveBeenCalledTimes(1)
  })

  it('retries at once when the browser says the network is back', () => {
    const { onRetry } = renderState()
    window.dispatchEvent(new Event('online'))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('leaves a running try alone for 20 seconds, and replaces it when the network returns', () => {
    const { onRetry } = renderState({ retrying: true })
    vi.advanceTimersByTime(19_999)
    expect(onRetry).not.toHaveBeenCalled()
    window.dispatchEvent(new Event('online'))
    expect(onRetry).toHaveBeenCalledExactlyOnceWith(false)
    vi.advanceTimersByTime(1)
    expect(onRetry).toHaveBeenCalledTimes(2)
  })

  it('keeps replacing tries that get stuck one after another', () => {
    const { onRetry } = renderState({ retrying: true })
    for (let tries = 1; tries <= 3; tries += 1) {
      act(() => void vi.advanceTimersByTime(20_000))
      expect(onRetry).toHaveBeenCalledTimes(tries)
    }
  })

  it('an automatic try and its failure change no words, so the live region stays quiet', () => {
    const { setProps } = renderState()
    const before = screen.getByRole('status').textContent
    setProps({ retrying: true })
    expect(screen.getByRole('status').textContent).toBe(before)
    setProps({ failedRetries: 1 })
    expect(screen.getByRole('status').textContent).toBe(before)
  })
})

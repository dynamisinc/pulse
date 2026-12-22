/**
 * Story 13: `WorldStateFrame` / `usePortalWorldState`. The shell's `useActiveAlerts` is stubbed
 * here (its live push path is covered end to end in `alertsAbsorption.test.tsx`).
 */
import { render, renderHook, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import { SKIN_CSS_VARS } from '@/features/channels'
import type { Alert } from '@/features/participant-shell/components/AlertBar/alertTypes'
import { ShellContextProvider } from '@/features/participant-shell/mountContract'
import {
  ModuleFrame,
  PortalFrameEnvironmentProvider,
  PortalLayout,
  createPortalModuleRegistry,
  type PortalModuleProps,
} from '../layout'
import { PortalMasthead } from '../masthead'
import { PortalSkinScope } from '../skin'
import { WorldStateFrame } from './WorldStateFrame'
import { usePortalWorldState } from './usePortalWorldState'
import { PORTAL_WORLD_STATES, WORLD_RULE_VAR, type PortalWorldState } from './worldState'

const active = vi.hoisted(() => ({ alerts: [] as Alert[] }))

vi.mock('@/features/participant-shell/components/AlertBar/useActiveAlerts', () => ({
  useActiveAlerts: () => active.alerts,
}))
vi.mock('@/core/exerciseContext', () => ({
  useExerciseContext: () => ({ exerciseId: 'ex-1', exerciseName: 'X', timeZone: 'UTC' }),
}))

const NOW = Date.parse('2026-12-02T14:00:00Z')

beforeEach(() => {
  active.alerts = []
  setExerciseClock({ scenarioNow: () => new Date(NOW) })
})

afterEach(() => resetExerciseClock())

function set(state: PortalWorldState) {
  active.alerts = state === 'normal'
    ? []
    : [{ id: state, severity: state, message: 'Shelter now', scenarioTime: '2026-12-02T14:00:00Z' }]
}

function StubModule({ moduleId }: PortalModuleProps) {
  return (
    <ModuleFrame moduleId={moduleId} title="Top Stories" status="ready">
      <p>The same published story</p>
    </ModuleFrame>
  )
}

const registry = createPortalModuleRegistry()
registry.register(
  { id: 'topStories', channelId: 'news', region: 'lead', order: 10, Component: StubModule },
)

function Page() {
  return (
    <ShellContextProvider value={{ variant: 'full', scenarioNow: new Date(NOW) }}>
      <MemoryRouter>
        <PortalSkinScope>
          <WorldStateFrame
            masthead={(
              <PortalMasthead
                masthead={{ name: 'Atlanta Today', tagline: null, logo: null }}
                hero={<div>hero</div>}
              />
            )}
          >
            <PortalFrameEnvironmentProvider
              value={{ channelsKnown: true, isChannelEnabled: () => true, trackClick: vi.fn() }}
            >
              <PortalLayout
                layoutKey="anchor"
                modules={[{ id: 'topStories', channelId: 'news' }]}
                registry={registry}
              />
            </PortalFrameEnvironmentProvider>
          </WorldStateFrame>
        </PortalSkinScope>
      </MemoryRouter>
    </ShellContextProvider>
  )
}

const frame = () => screen.getByTestId('portal-world-state')

describe('usePortalWorldState', () => {
  it('follows the active set up and back to normal', () => {
    const view = renderHook(() => usePortalWorldState())
    expect(view.result.current).toBe('normal')
    for (const state of ['info', 'advisory', 'emergency', 'normal'] as const) {
      set(state)
      view.rerender()
      expect(view.result.current).toBe(state)
    }
  })
})

describe('WorldStateFrame', () => {
  it.each(PORTAL_WORLD_STATES)('marks the %s state and sets the rule only when alerted', state => {
    set(state)
    render(<Page />)
    expect(frame()).toHaveAttribute('data-world-state', state)
    expect(frame().style.getPropertyValue(WORLD_RULE_VAR) === '').toBe(state === 'normal')
    expect(frame().style.getPropertyValue(SKIN_CSS_VARS.bg) === '').toBe(state === 'normal')
  })

  it('renders identical content, with no added words, in all four states', () => {
    const markup = PORTAL_WORLD_STATES.map(state => {
      set(state)
      const view = render(<Page />)
      // React ids differ per mount; they are not content.
      const html = frame().innerHTML.replace(/(id|aria-labelledby)="[^"]*"/g, '')
      view.unmount()
      return html
    })
    expect(new Set(markup).size).toBe(1)
    expect(markup[0]).toContain('The same published story')
    expect(markup[0]).not.toMatch(/emergency|advisory|breaking|live updates|watch live/i)
  })

  it('adds no bar, banner or live region: only its own hidden, empty rule', () => {
    set('emergency')
    render(
      <PortalSkinScope>
        <WorldStateFrame masthead={<p>masthead </p>}><p>content</p></WorldStateFrame>
      </PortalSkinScope>,
    )
    expect(frame().textContent).toBe('masthead content')
    expect(frame().children).toHaveLength(3)
    const rule = screen.getByTestId('portal-world-rule')
    expect(rule).toHaveAttribute('aria-hidden', 'true')
    expect(rule).toBeEmptyDOMElement()
    for (const attribute of ['role', 'aria-live', 'aria-hidden', 'aria-label']) {
      expect(frame()).not.toHaveAttribute(attribute)
    }
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('draws the rule between the masthead and the content, wherever they are wrapped', () => {
    render(
      <PortalSkinScope>
        <WorldStateFrame masthead={<div><div>masthead</div></div>}>
          <section><div>content</div></section>
        </WorldStateFrame>
      </PortalSkinScope>,
    )
    const rule = screen.getByTestId('portal-world-rule')
    expect(rule.previousElementSibling).toHaveTextContent('masthead')
    expect(rule.nextElementSibling).toHaveTextContent('content')
  })

  it('keeps the EXERCISE watermark slot on the hero in the emergency state (NFR-008)', () => {
    set('emergency')
    render(<Page />)
    expect(screen.getByTestId('portal-masthead-hero'))
      .toContainElement(screen.getByTestId('watermark-slot'))
  })

  it('needs the portal skin scope (fails closed, no implied default)', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const bare = (children: ReactNode) => () => render(<>{children}</>)
    expect(bare(<WorldStateFrame masthead={null}>x</WorldStateFrame>)).toThrow(/SkinScope/)
    quiet.mockRestore()
  })
})

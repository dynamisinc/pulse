/**
 * features/evaluator/offeredWorldChannels.test.tsx
 * ---------------------------------------------------------------------------
 * #936: the Evaluator dashboard's World view, Replay and timeline with Portal, Press and Weather
 * switched out, and with everything offered. Each test sets the switches it needs; none depends on
 * the values in `core/config/offeredFeatures.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ThemeProvider } from '@mui/material/styles'
import { cobraTheme } from '@/theme/cobraTheme'
import { EvaluatorStateProvider } from './contexts/EvaluatorStateContext'
import { WorldView } from './components/WorldView'
import { ReplayPlayer } from './components/replay/ReplayPlayer'
import { TimelineExplorer } from './components/TimelineExplorer'
import { isWorldChannelOffered, offeredWorldChannel } from './offeredWorldChannels'
import { hideChannels, resetOfferedFeatures } from '@/test/offeredFeatures'

vi.mock('@/core/config/offeredFeatures', async () =>
  (await import('@/test/offeredFeatures')).offeredFeaturesMock())

beforeEach(() => {
  resetOfferedFeatures()
})

afterEach(() => {
  resetOfferedFeatures()
})

function renderInState(ui: React.ReactElement) {
  return render(
    <ThemeProvider theme={cobraTheme}>
      <EvaluatorStateProvider>{ui}</EvaluatorStateProvider>
    </ThemeProvider>,
  )
}

describe('offeredWorldChannel', () => {
  it('keeps Portal while it is offered and falls back to Pulse when it is not', () => {
    expect(isWorldChannelOffered('portal')).toBe(true)
    expect(offeredWorldChannel('portal')).toBe('portal')

    hideChannels('portal')
    expect(isWorldChannelOffered('portal')).toBe(false)
    expect(isWorldChannelOffered('pulse')).toBe(true)
    expect(offeredWorldChannel('portal')).toBe('pulse')
  })
})

describe('the Evaluator dashboard with Portal, Press and Weather switched out', () => {
  beforeEach(() => {
    hideChannels('portal', 'press', 'weather')
  })

  it('World view shows the Pulse stage with no tabs and no Portal, Press or Weather labels', () => {
    renderInState(<WorldView />)
    expect(screen.queryByRole('button', { name: 'PORTAL' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'PULSE' })).toBeNull()
    expect(screen.queryByText('Fairhaven Today')).toBeNull()
    expect(screen.queryByText('The Wire Room')).toBeNull()
    expect(screen.queryByText('Weather Desk')).toBeNull()
    expect(screen.getByText('Pulse')).toBeTruthy()
  })

  it('Replay offers no Portal tab', () => {
    renderInState(<ReplayPlayer />)
    expect(screen.queryByRole('button', { name: 'FAIRHAVEN TODAY' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'PULSE' })).toBeNull()
  })

  it('the timeline channel filter has no PORTAL chip', () => {
    renderInState(<TimelineExplorer />)
    // The filter chips are clickable (buttons); the rows' channel tags are not.
    expect(screen.getByRole('button', { name: 'PULSE' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'PORTAL' })).toBeNull()
  })
})

describe('the Evaluator dashboard with everything offered', () => {
  it('World view offers both tabs and names every channel', () => {
    renderInState(<WorldView />)
    expect(screen.getByRole('button', { name: 'PORTAL' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'PULSE' })).toBeTruthy()
    expect(screen.getByText('Fairhaven Today')).toBeTruthy()
    expect(screen.getByText('The Wire Room')).toBeTruthy()
    expect(screen.getByText('Weather Desk')).toBeTruthy()
  })

  it('Replay offers both tabs and the timeline a PORTAL chip', () => {
    renderInState(
      <>
        <ReplayPlayer />
        <TimelineExplorer />
      </>,
    )
    expect(screen.getByRole('button', { name: 'FAIRHAVEN TODAY' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'PORTAL' })).toBeTruthy()
  })
})

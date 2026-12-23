/* eslint-disable react-refresh/only-export-components -- test-only helpers */
/**
 * features/press/testing/readHarness.tsx
 * ---------------------------------------------------------------------------
 * TEST-ONLY harness for the press read pages (story 09). The REAL channel, hooks, guards and
 * mock adapters run; each test file mocks `@/core/exerciseContext` and `@/core/auth/session`.
 * A fake realtime connection and manual frames drive live pushes. Never import from app code.
 */

import { act } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, vi } from 'vitest'
import { FakeConnection, manualFrames } from '@/features/channels/data/dataTestUtils'
import { resetContentViewTelemetry } from '@/features/channels/data/useContentViewTelemetry'
import { resetTelemetryBuffer } from '@/core/telemetry'
import type { ChannelContentDto, ChannelContentSummaryDto } from '@/features/channels/contract'
import { installComposerHarness, renderWithProviders } from '../composer/sheet/testing/composerTestUtils'
import { ExerciseEndedProvider } from '@/features/participant-shell/writeGate'
import { installPressPublicMock } from '../mocks/installPressPublicMock'
import { PressChannel } from '../PressChannel'
import '../skin'

export function installReadHarness(): void {
  installComposerHarness()
  let uninstall = () => {}
  beforeEach(() => {
    uninstall = installPressPublicMock()
    resetTelemetryBuffer()
    resetContentViewTelemetry()
    setScroll(0)
  })
  afterEach(() => {
    uninstall()
    vi.restoreAllMocks()
  })
}

export function setScroll(y: number): void {
  Object.defineProperty(window, 'scrollY', { configurable: true, value: y })
  act(() => {
    window.dispatchEvent(new Event('scroll'))
  })
}

function Where({ goTo }: { readonly goTo?: string }) {
  const navigate = useNavigate()
  const location = useLocation()
  return (
    <>
      <p data-testid="where">{`${location.pathname}${location.search}`}</p>
      <button type="button" onClick={() => void navigate('/press/compose')}>go compose</button>
      {goTo === undefined
        ? null
        : <button type="button" onClick={() => void navigate(goTo)}>go to</button>}
    </>
  )
}

function EndedGate({ initial, expose, children }: {
  readonly initial: boolean
  readonly expose: (set: (ended: boolean) => void) => void
  readonly children: ReactNode
}) {
  const [ended, setEnded] = useState(initial)
  expose(setEnded)
  return <ExerciseEndedProvider ended={ended}>{children}</ExerciseEndedProvider>
}

export function mountPress(
  path: string,
  options: { readonly goTo?: string, readonly ended?: boolean } = {},
) {
  const connection = new FakeConnection()
  const frames = manualFrames()
  const stream = { connection, scheduleFrame: frames.scheduleFrame }
  let flip: (ended: boolean) => void = () => {}
  const result = renderWithProviders(
    <EndedGate initial={options.ended === true} expose={set => { flip = set }}>
      <Routes>
        <Route
          path="/press/*"
          element={<PressChannel options={{ stream, compose: { debounceMs: 60 } }} />}
        />
      </Routes>
      <Where goTo={options.goTo} />
    </EndedGate>,
    path,
  )
  const push = (event: string, payload: unknown) => {
    act(() => {
      connection.emit(event, payload)
      frames.tick()
    })
  }
  const setHubState = (state: Parameters<FakeConnection['setState']>[0]) => {
    act(() => {
      connection.setState(state)
      frames.tick()
    })
  }
  /** The shell's EndEx flip, on the mounted page. */
  const endExercise = () => act(() => flip(true))
  return { ...result, push, setHubState, endExercise }
}

export function summaryFrame(
  base: ChannelContentDto,
  over: Partial<ChannelContentSummaryDto>,
): ChannelContentSummaryDto {
  const { byline, bodyHtml, media, revisions, pairedPostId, alertId, ...summary } = base
  void [byline, bodyHtml, media, revisions, pairedPostId, alertId]
  return { ...summary, ...over }
}

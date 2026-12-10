/**
 * Story 15 ACs "View telemetry", "Dwell", "Invisible to the reader" and "Shared
 * screens": `useContentViewTelemetry` emits one `article_view` per session + item
 * and one `content_dwell` (visible time only, clamped), session-level on a
 * read-only session, never visible to the reader and never throwing into the page.
 */

import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { useOptionalSession } from '@/core/auth/session'
import { useOptionalExerciseContext } from '@/core/exerciseContext'
import { getEmittedTelemetryEvents, resetTelemetryBuffer, type TelemetryEventV0 } from '@/core/telemetry'
import { MOCK_PUBLISHED_ARTICLE, MOCK_RETRACTED_RELEASE, MOCK_REVISED_WEATHER_PRODUCT } from '../mocks'
import {
  CONTENT_DWELL_MAX_SECONDS,
  resetContentViewTelemetry,
  useContentViewTelemetry,
} from './useContentViewTelemetry'

vi.mock('@/core/auth/session', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/auth/session')>()
  return { ...actual, useOptionalSession: vi.fn() }
})

vi.mock('@/core/exerciseContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/exerciseContext')>()
  return { ...actual, useOptionalExerciseContext: vi.fn() }
})

let now = 0
let visibility: 'visible' | 'hidden' = 'visible'

function setVisibility(next: 'visible' | 'hidden'): void {
  visibility = next
  document.dispatchEvent(new Event('visibilitychange'))
}

function setSession(isReadOnly: boolean): void {
  ;(useOptionalSession as Mock).mockReturnValue({ accountId: 'acct-1', isReadOnly })
}

const events = (type: string) => getEmittedTelemetryEvents().filter(e => e.eventType === type)

function first(type: string): TelemetryEventV0 {
  const event = events(type)[0]
  if (!event) throw new Error(`no ${type} event was emitted`)
  return event
}

beforeEach(() => {
  now = 1000
  visibility = 'visible'
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  setSession(false)
  ;(useOptionalExerciseContext as Mock).mockReturnValue({
    exerciseId: 'ex-1',
    timeZone: 'America/Chicago',
  })
  resetTelemetryBuffer()
  resetContentViewTelemetry()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('article_view', () => {
  it('emits one view with channel, target, kind, times and the actor', () => {
    renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    expect(events('article_view')).toHaveLength(1)
    const view = first('article_view')
    expect(view.channel).toBe('news')
    expect(view.target).toEqual({ entityType: 'content_item', entityId: MOCK_PUBLISHED_ARTICLE.id })
    expect(view.payload).toMatchObject({ kind: 'article' })
    expect(view.actor).toMatchObject({ kind: 'participant', participantId: 'acct-1' })
    expect(view.scenarioTime).toBeTruthy()
    expect(view.wallClockTime).toBeTruthy()
  })

  it('does not re-emit on re-render or re-mount', () => {
    const { rerender, unmount } = renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    rerender()
    unmount()
    renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    expect(events('article_view')).toHaveLength(1)
  })

  it('emits again after a session reset and for a different item', () => {
    renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    resetContentViewTelemetry()
    renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    renderHook(() => useContentViewTelemetry(MOCK_REVISED_WEATHER_PRODUCT))
    expect(events('article_view')).toHaveLength(3)
  })

  it('waits for the tab to be shown', () => {
    visibility = 'hidden'
    renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    expect(events('article_view')).toHaveLength(0)
    setVisibility('visible')
    expect(events('article_view')).toHaveLength(1)
  })

  it('emits nothing while loading, for a tombstone, when disabled, or outside a session', () => {
    renderHook(() => useContentViewTelemetry(undefined))
    renderHook(() => useContentViewTelemetry(MOCK_RETRACTED_RELEASE))
    renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE, { enabled: false }))
    ;(useOptionalSession as Mock).mockReturnValue(undefined)
    renderHook(() => useContentViewTelemetry(MOCK_REVISED_WEATHER_PRODUCT))
    expect(getEmittedTelemetryEvents()).toHaveLength(0)
  })

  it('carries only allow-listed extra payload', () => {
    renderHook(() =>
      useContentViewTelemetry(MOCK_REVISED_WEATHER_PRODUCT, {
        extraPayload: { productType: 'warning', secret: 'x' } as { productType: string },
      }),
    )
    const view = first('article_view')
    expect(view.payload).toMatchObject({ productType: 'warning' })
    expect(view.payload).not.toHaveProperty('secret')
  })
})

describe('content_dwell', () => {
  it('emits visible seconds on unmount', () => {
    const { unmount } = renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    now += 12_400
    unmount()
    expect(events('content_dwell')).toHaveLength(1)
    const dwell = [first('content_dwell')]
    expect(dwell[0]?.payload).toMatchObject({ seconds: 12, kind: 'article' })
    expect(dwell[0]?.target).toEqual({ entityType: 'content_item', entityId: MOCK_PUBLISHED_ARTICLE.id })
  })

  it('does not count hidden time, and sends once when the tab hides then unmounts', () => {
    const { unmount } = renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    now += 5000
    setVisibility('hidden')
    now += 60_000
    unmount()
    expect(events('content_dwell')).toHaveLength(1)
    const dwell = [first('content_dwell')]
    expect(dwell[0]?.payload).toMatchObject({ seconds: 5 })
  })

  it('clamps to the maximum', () => {
    const { unmount } = renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    now += 10 * 3600 * 1000
    unmount()
    expect(first('content_dwell').payload).toMatchObject({ seconds: CONTENT_DWELL_MAX_SECONDS })
  })

  it('sends nothing for a sub-second stay', () => {
    const { unmount } = renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    now += 300
    unmount()
    expect(events('content_dwell')).toHaveLength(0)
  })
})

describe('shared screens and invisibility', () => {
  it('marks every event session-level on a read-only session', () => {
    setSession(true)
    const { unmount } = renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    now += 4000
    unmount()
    const all = getEmittedTelemetryEvents()
    expect(all.map(e => e.eventType)).toEqual(['article_view', 'content_dwell'])
    for (const event of all) {
      expect(event.payload).toMatchObject({ sessionLevel: true })
      expect(event.actor).toMatchObject({ participantId: 'acct-1', sessionId: 'acct-1' })
    }
  })

  it('does not claim sessionLevel on a personal session', () => {
    renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    expect(first('article_view').payload).not.toHaveProperty('sessionLevel')
  })

  it('renders nothing and raises no warnings or errors', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { result, unmount } = renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    now += 3000
    unmount()
    expect(result.current).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })
})

/**
 * Story 15 ACs "View telemetry", "Dwell", "Invisible to the reader" and "Shared
 * screens": `useContentViewTelemetry` emits one `article_view` per session + item
 * and one `content_dwell` (visible time only, clamped), session-level on a
 * read-only session, never visible to the reader and never throwing into the page.
 */

import { StrictMode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { runSessionResets } from '@/core/auth/sessionReset'
import { useOptionalSession } from '@/core/auth/session'
import { useOptionalExerciseContext } from '@/core/exerciseContext'
import {
  buildAndEmit,
  getEmittedTelemetryEvents,
  resetTelemetryBuffer,
  type TelemetryEventV0,
} from '@/core/telemetry'
import type { ChannelContentReadDto } from '../contract'
import {
  MOCK_PUBLISHED_ARTICLE,
  MOCK_RETRACTED_RELEASE,
  MOCK_REVISED_WEATHER_PRODUCT,
} from '../mocks'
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

vi.mock('@/core/telemetry', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/telemetry')>()
  return { ...actual, buildAndEmit: vi.fn(actual.buildAndEmit) }
})

let now = 0
let visibility: 'visible' | 'hidden' = 'visible'

function setVisibility(next: 'visible' | 'hidden'): void {
  visibility = next
  document.dispatchEvent(new Event('visibilitychange'))
}

function setSession(isReadOnly: boolean, accountId = 'acct-1'): void {
  ;(useOptionalSession as Mock).mockReturnValue({ accountId, isReadOnly })
}

function setExercise(exerciseId = 'ex-1'): void {
  ;(useOptionalExerciseContext as Mock).mockReturnValue({ exerciseId, timeZone: 'America/Chicago' })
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
  setExercise()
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

describe('once per session and item (M-7)', () => {
  it('emits exactly one view under StrictMode', () => {
    renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE), { wrapper: StrictMode })
    expect(events('article_view')).toHaveLength(1)
  })

  it('emits again after the REAL session reset entry point runs', () => {
    renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    runSessionResets()
    renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    expect(events('article_view')).toHaveLength(2)
  })

  it('emits again for a different account and for a different exercise', () => {
    renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    setSession(false, 'acct-2')
    renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    setExercise('ex-2')
    renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    expect(events('article_view')).toHaveLength(3)
  })

  it('emits nothing without an exercise context', () => {
    ;(useOptionalExerciseContext as Mock).mockReturnValue(undefined)
    renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    expect(getEmittedTelemetryEvents()).toHaveLength(0)
  })

  it('emits the view when the session arrives after the page is already visible (L-1)', () => {
    ;(useOptionalSession as Mock).mockReturnValue(undefined)
    const { rerender } = renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    expect(events('article_view')).toHaveLength(0)
    setSession(false)
    rerender()
    expect(events('article_view')).toHaveLength(1)
  })
})

describe('content_dwell accumulation (M-4)', () => {
  it('totals visible time across hide / show / hide and sends ONE event at unmount', () => {
    const { unmount } = renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    now += 4000
    setVisibility('hidden')
    now += 90_000
    expect(events('content_dwell')).toHaveLength(0)
    setVisibility('visible')
    now += 6000
    setVisibility('hidden')
    now += 30_000
    unmount()
    expect(events('content_dwell')).toHaveLength(1)
    expect(first('content_dwell').payload).toMatchObject({ seconds: 10 })
  })

  it('sends the total on pagehide, once, and nothing more at unmount', () => {
    const { unmount } = renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    now += 7000
    window.dispatchEvent(new Event('pagehide'))
    expect(first('content_dwell').payload).toMatchObject({ seconds: 7 })
    now += 5000
    unmount()
    expect(events('content_dwell')).toHaveLength(1)
  })

  it('starts a fresh accumulation when restored from the bfcache', () => {
    const { unmount } = renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
    now += 7000
    window.dispatchEvent(new Event('pagehide'))
    const restore = new Event('pageshow') as PageTransitionEvent
    Object.defineProperty(restore, 'persisted', { value: true })
    act(() => {
      window.dispatchEvent(restore)
    })
    now += 3000
    unmount()
    const seconds = events('content_dwell').map(e => (e.payload as { seconds: number }).seconds)
    expect(seconds).toEqual([7, 3])
    expect(events('article_view')).toHaveLength(1)
  })

  it('sends ONE dwell per item per mount even when productType arrives late', () => {
    const { rerender, unmount } = renderHook(
      ({ productType }: { productType: string | undefined }) =>
        useContentViewTelemetry(MOCK_REVISED_WEATHER_PRODUCT, {
          extraPayload: productType ? { productType } : undefined,
        }),
      { initialProps: { productType: undefined as string | undefined } },
    )
    now += 3000
    rerender({ productType: 'warning' })
    now += 2000
    unmount()
    expect(events('content_dwell')).toHaveLength(1)
    expect(first('content_dwell').payload).toMatchObject({ seconds: 5, productType: 'warning' })
    expect(events('article_view')).toHaveLength(1)
  })

  it('emits A\'s dwell with A\'s own context when the item changes to B', () => {
    const { rerender } = renderHook(
      ({ item }: { item: ChannelContentReadDto }) => useContentViewTelemetry(item),
      { initialProps: { item: MOCK_PUBLISHED_ARTICLE as ChannelContentReadDto } },
    )
    now += 4000
    rerender({ item: MOCK_REVISED_WEATHER_PRODUCT })
    const dwell = first('content_dwell')
    expect(dwell.channel).toBe('news')
    expect(dwell.target).toEqual({ entityType: 'content_item', entityId: MOCK_PUBLISHED_ARTICLE.id })
    expect(dwell.payload).toMatchObject({ seconds: 4, kind: MOCK_PUBLISHED_ARTICLE.kind })
    const views = events('article_view')
    expect(views.map(v => v.channel)).toEqual(['news', 'weather'])
  })

  it('still emits A\'s dwell when the item goes away (the next permalink is loading)', () => {
    const { rerender } = renderHook(
      ({ item }: { item: ChannelContentReadDto | undefined }) => useContentViewTelemetry(item),
      { initialProps: { item: MOCK_PUBLISHED_ARTICLE as ChannelContentReadDto | undefined } },
    )
    now += 3000
    rerender({ item: undefined })
    expect(first('content_dwell').payload).toMatchObject({ seconds: 3 })
    expect(first('content_dwell').channel).toBe('news')
  })

  it('never surfaces an emitter failure to the page', () => {
    ;(buildAndEmit as Mock).mockImplementation(() => {
      throw new Error('sink exploded')
    })
    try {
      expect(() => {
        const { unmount } = renderHook(() => useContentViewTelemetry(MOCK_PUBLISHED_ARTICLE))
        now += 5000
        unmount()
      }).not.toThrow()
    } finally {
      ;(buildAndEmit as Mock).mockReset()
    }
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
      // M-5: no participantId on a shared session; a session-level actor the schema accepts.
      expect(event.actor).toEqual({ kind: 'system', sessionId: 'acct-1' })
      expect(event.actor).not.toHaveProperty('participantId')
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

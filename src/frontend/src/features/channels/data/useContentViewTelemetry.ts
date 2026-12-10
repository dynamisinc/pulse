/**
 * features/channels/data/useContentViewTelemetry.ts
 * ---------------------------------------------------------------------------
 * Reader telemetry for a content page: `article_view` and `content_dwell`
 * (channels-foundation story 15, #711; FC-6 / FC-6b; XC-004, NWS-030, COR-015).
 * Participant world. It renders NOTHING and returns nothing.
 *
 *   useContentViewTelemetry(item, { extraPayload?, enabled? })
 *
 * Mount it on an article / release / weather-product page, passing the item the
 * page shows (`undefined` while loading; a tombstone is never a view).
 *
 * WHAT IS EMITTED (both through the caller-safe `buildAndEmit`, which never
 * throws into the page; this hook adds its own try/catch on top)
 *   - `article_view`, once per session + item, as soon as the page is VISIBLE
 *     (a page opened in a background tab waits until the tab is shown). The
 *     once-guard is module level, keyed `exerciseId | accountId | itemId`, so
 *     re-mounts, re-renders and StrictMode double-effects do not re-emit; a
 *     session reset (sign-out / identity change) clears it. List scans never
 *     reach this hook, so they emit nothing.
 *   - `content_dwell`, once per mount, at the FIRST of unmount / tab hidden /
 *     page hide: `payload.seconds` is the VISIBLE time only (a hidden tab does
 *     not accrue), measured on the monotonic `performance.now()` (never the
 *     wall clock), rounded, clamped to `CONTENT_DWELL_MAX_SECONDS`. A sub-second
 *     stay is noise and is not sent (so StrictMode's simulated unmount sends
 *     nothing). Best-effort: if it cannot be sent, nothing happens.
 *
 * ENVELOPE. `channel` = the item's channel; `target` = `{ entityType:
 * 'content_item', entityId }`; scenario time from `scenarioNow()` and wall time
 * from `wallClockNowIso()` (telemetry-only, COR-053); `exerciseId` / `timeZone`
 * from the exercise context (stamping only). `payload.kind` = the item's kind,
 * plus ALLOW-LISTED `extraPayload` (today only `productType`; anything else a
 * caller passes is dropped, so a channel cannot widen the payload).
 *
 * ATTRIBUTION (NWS-030, COR-015). A view is session-level evidence, not proof of
 * a person (PIO teams share screens). The actor is the bound account (a
 * participant event requires a `participantId`); on a read-only (shared
 * credential) session the same id also fills `sessionId`, and EVERY event on
 * such a session carries `payload.sessionLevel: true` so evaluation never reads
 * it as a person. The session has no other "shared" signal today.
 *
 * INVISIBLE. No UI, no attribute, no toast, no console output of its own (the
 * sink's console line is DEV-only, in `core/telemetry`). Outside a session or
 * an exercise context it silently does nothing: telemetry never breaks a page.
 */

import { useEffect, useLayoutEffect, useRef } from 'react'
import { registerSessionReset } from '@/core/auth/sessionReset'
import { useOptionalSession } from '@/core/auth/session'
import { scenarioNow } from '@/core/clock'
import { useOptionalExerciseContext } from '@/core/exerciseContext'
import { buildAndEmit, type TelemetryChannel } from '@/core/telemetry'
import { wallClockNowIso } from '@/core/time/wallClock'
import type { ChannelContentReadDto } from '../contract'

/** The longest dwell reported: a tab left open overnight is not 8 hours of reading. */
export const CONTENT_DWELL_MAX_SECONDS = 1800

/** The only extra payload keys a caller may add (FC-6b). */
const ALLOWED_EXTRA_PAYLOAD_KEYS = ['productType'] as const

/** Allow-listed extra payload (today: the weather product type). */
export interface ContentViewExtraPayload {
  readonly productType?: string
}

export interface ContentViewTelemetryOptions {
  /** Extra payload, filtered to the allow-list. */
  readonly extraPayload?: ContentViewExtraPayload
  /** `false` turns the hook off (e.g. while the page is not actually shown). Default `true`. */
  readonly enabled?: boolean
}

const viewedKeys = new Set<string>()

/** Forgets which items were viewed (a session reset; also for tests). */
export function resetContentViewTelemetry(): void {
  viewedKeys.clear()
}

registerSessionReset(resetContentViewTelemetry, import.meta.hot ?? undefined)

function allowedExtra(extra: ContentViewExtraPayload | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!extra) return out
  for (const key of ALLOWED_EXTRA_PAYLOAD_KEYS) {
    const value = extra[key]
    if (typeof value === 'string' && value.length > 0) out[key] = value
  }
  return out
}

interface TelemetryContext {
  readonly exerciseId: string
  readonly timeZone: string
  readonly accountId: string
  readonly isReadOnly: boolean
  readonly channel: TelemetryChannel
  readonly kind: string
  readonly extra: Record<string, string>
}

function emit(
  eventType: 'article_view' | 'content_dwell',
  itemId: string,
  ctx: TelemetryContext,
  payload: Record<string, unknown>,
): void {
  try {
    buildAndEmit({
      exerciseId: ctx.exerciseId,
      eventType,
      channel: ctx.channel,
      actor: ctx.isReadOnly
        ? { kind: 'participant', participantId: ctx.accountId, sessionId: ctx.accountId }
        : { kind: 'participant', participantId: ctx.accountId },
      wallClockTime: wallClockNowIso(),
      scenarioTime: scenarioNow().toISOString(),
      timeZone: ctx.timeZone,
      target: { entityType: 'content_item', entityId: itemId },
      payload: { kind: ctx.kind, ...ctx.extra, ...(ctx.isReadOnly ? { sessionLevel: true } : {}), ...payload },
    })
  } catch {
    // Best-effort: telemetry never surfaces to the reader.
  }
}

export function useContentViewTelemetry(
  item: ChannelContentReadDto | null | undefined,
  options: ContentViewTelemetryOptions = {},
): void {
  const session = useOptionalSession()
  const exercise = useOptionalExerciseContext()
  const itemId = item?.state === 'published' ? item.id : undefined
  const enabled = (options.enabled ?? true) && itemId !== undefined

  // The newest values, read by the long-lived effect without re-running it.
  const contextRef = useRef<TelemetryContext | null>(null)
  useLayoutEffect(() => {
    contextRef.current =
      session && exercise && item
        ? {
          exerciseId: exercise.exerciseId,
          timeZone: exercise.timeZone,
          accountId: session.accountId,
          isReadOnly: session.isReadOnly,
          channel: item.channelId,
          kind: item.kind,
          extra: allowedExtra(options.extraPayload),
        }
        : null
  })

  useEffect(() => {
    if (!enabled || itemId === undefined) return undefined

    let viewed = false
    let dwellSent = false
    let visibleSince: number | null = null
    let visibleMs = 0

    const sendView = (): void => {
      const ctx = contextRef.current
      if (viewed || !ctx) return
      viewed = true
      const key = `${ctx.exerciseId}|${ctx.accountId}|${itemId}`
      if (viewedKeys.has(key)) return
      viewedKeys.add(key)
      emit('article_view', itemId, ctx, {})
    }

    const showing = (): void => {
      visibleSince ??= performance.now()
      sendView()
    }

    const hiding = (): void => {
      if (visibleSince !== null) {
        visibleMs += performance.now() - visibleSince
        visibleSince = null
      }
    }

    const flushDwell = (): void => {
      hiding()
      const ctx = contextRef.current
      if (dwellSent || !ctx) return
      const seconds = Math.min(Math.round(visibleMs / 1000), CONTENT_DWELL_MAX_SECONDS)
      if (seconds < 1) return
      dwellSent = true
      emit('content_dwell', itemId, ctx, { seconds })
    }

    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') flushDwell()
      else if (!dwellSent) showing()
    }

    if (document.visibilityState !== 'hidden') showing()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', flushDwell)

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', flushDwell)
      flushDwell()
    }
  }, [enabled, itemId])
}

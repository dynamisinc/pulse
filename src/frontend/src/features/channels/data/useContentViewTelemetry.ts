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
 *   - `content_dwell`: ONE event per mount (and per bfcache restore) carrying
 *     the TOTAL visible time. The clock runs while the page is visible and is
 *     paused by every hide and resumed by every show, accumulating across any
 *     number of hide/show cycles; the event is sent at the first of unmount or
 *     `pagehide`. `payload.seconds` is rounded, clamped to
 *     `CONTENT_DWELL_MAX_SECONDS`, and measured on the monotonic
 *     `performance.now()` (never the wall clock). A sub-second total is noise
 *     and is not sent (so StrictMode's simulated unmount sends nothing). If the
 *     page is restored from the bfcache after a `pagehide` emit
 *     (`pageshow` with `persisted`), a fresh accumulation starts. Best-effort:
 *     a tab that is hard-closed without `pagehide`/unmount loses its dwell, and
 *     that loss is accepted.
 *
 * KNOWN GAPS. (L-7) The close-time dwell is sent through the normal telemetry
 * sink with no `keepalive`, so the browser may cancel it on a hard close. (L-8)
 * There is no "shared session" signal today other than the read-only session
 * (`isReadOnly`, the shared credential); a personal session on a shared screen
 * cannot be recognised, so `sessionLevel` is only ever set for read-only.
 *
 * ENVELOPE. `channel` = the item's channel; `target` = `{ entityType:
 * 'content_item', entityId }`; scenario time from `scenarioNow()` and wall time
 * from `wallClockNowIso()` (telemetry-only, COR-053); `exerciseId` / `timeZone`
 * from the exercise context (stamping only). `payload.kind` = the item's kind,
 * plus ALLOW-LISTED `extraPayload` (today only `productType`; anything else a
 * caller passes is dropped, so a channel cannot widen the payload).
 *
 * ATTRIBUTION (NWS-030, COR-015). A view is session-level evidence, not proof of
 * a person (PIO teams share screens). On a personal session the actor is the
 * bound account (`kind: 'participant'` + `participantId`). On a read-only
 * (shared credential) session NO `participantId` is sent: the actor is
 * `{ kind: 'system', sessionId }` (what the server's envelope authority makes
 * of it anyway, and enough for the client schema's COR-015 reach rule), and
 * EVERY event carries `payload.sessionLevel: true` so evaluation never reads it
 * as a person. The server restamps `sessionId` / `participantId` regardless.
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

/**
 * The part of an item the hook reads. A permalink read satisfies it; so does a page that shows a
 * resolved view without a content id (the weather site's current forecast, keyed by its permalink).
 */
export type ContentViewSubject = Pick<ChannelContentReadDto, 'id' | 'state' | 'channelId' | 'kind'>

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
  /** The item this context was built for (a snapshot is only refreshed while it is unchanged). */
  readonly itemId: string | null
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
        ? { kind: 'system', sessionId: ctx.accountId }
        : { kind: 'participant', participantId: ctx.accountId },
      wallClockTime: wallClockNowIso(),
      scenarioTime: scenarioNow().toISOString(),
      timeZone: ctx.timeZone,
      target: { entityType: 'content_item', entityId: itemId },
      payload: {
        kind: ctx.kind,
        ...ctx.extra,
        ...(ctx.isReadOnly ? { sessionLevel: true } : {}),
        ...payload,
      },
    })
  } catch {
    // Best-effort: telemetry never surfaces to the reader.
  }
}

export function useContentViewTelemetry(
  item: ContentViewSubject | null | undefined,
  options: ContentViewTelemetryOptions = {},
): void {
  const session = useOptionalSession()
  const exercise = useOptionalExerciseContext()
  const itemId = item?.state === 'published' ? item.id : undefined
  const enabled = (options.enabled ?? true) && itemId !== undefined

  const accountId = session?.accountId
  const isReadOnly = session?.isReadOnly === true
  const exerciseId = exercise?.exerciseId
  const timeZone = exercise?.timeZone
  const channel = item?.channelId
  const kind = item?.kind
  const productType = options.extraPayload?.productType

  // The newest context, read at EMIT time. Keeping it in a ref (not an effect dependency) means
  // a late-arriving `productType` or time zone never restarts the effect, so one mount still
  // sends ONE dwell per item. `null` outside a session or an exercise context.
  const contextRef = useRef<TelemetryContext | null>(null)
  useLayoutEffect(() => {
    contextRef.current =
      accountId !== undefined && exerciseId !== undefined && timeZone !== undefined
        && channel !== undefined && kind !== undefined
        ? {
          itemId: itemId ?? null,
          exerciseId,
          timeZone,
          accountId,
          isReadOnly,
          channel,
          kind,
          extra: allowedExtra({ productType }),
        }
        : null
  }, [itemId, accountId, isReadOnly, exerciseId, timeZone, channel, kind, productType])

  // Lets the view fire when the identity (session / exercise) arrives AFTER the page is visible.
  const showViewRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (!enabled || itemId === undefined) return undefined

    let dwellSent = false
    let visibleSince: number | null = null
    let visibleMs = 0

    // THIS item's context, captured when its effect starts (the layout effect has already
    // rewritten the ref for the NEW item by the time this effect's cleanup runs, so reading the
    // ref there would emit the old item's dwell with the new item's channel / kind, or drop it
    // when the ref went null). It is refreshed only while the item and identity are unchanged,
    // so a late `productType` for the same item still applies.
    let snapshot: TelemetryContext | null =
      contextRef.current?.itemId === itemId ? contextRef.current : null
    const latestForThisItem = (): TelemetryContext | null =>
      contextRef.current?.itemId === itemId ? contextRef.current : null
    const contextForDwell = (): TelemetryContext | null => {
      const latest = latestForThisItem()
      if (
        latest !== null
        && (snapshot === null
          || (latest.accountId === snapshot.accountId && latest.exerciseId === snapshot.exerciseId))
      ) {
        snapshot = latest
      }
      return snapshot
    }

    const sendView = (): void => {
      const ctx = latestForThisItem() ?? snapshot
      if (!ctx) return
      snapshot ??= ctx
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

    // Sends the ONE dwell with the total visible time (unmount / pagehide only).
    const flushDwell = (): void => {
      hiding()
      const ctx = contextForDwell()
      if (dwellSent || !ctx) return
      const seconds = Math.min(Math.round(visibleMs / 1000), CONTENT_DWELL_MAX_SECONDS)
      if (seconds < 1) return
      dwellSent = true
      emit('content_dwell', itemId, ctx, { seconds })
    }

    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') hiding()
      else showing()
    }

    // Restored from the bfcache after a pagehide emit: a fresh accumulation.
    const onPageShow = (event: PageTransitionEvent): void => {
      if (!event.persisted || !dwellSent) return
      dwellSent = false
      visibleMs = 0
      visibleSince = null
      if (document.visibilityState !== 'hidden') showing()
    }

    showViewRef.current = () => {
      if (visibleSince !== null) sendView()
    }
    if (document.visibilityState !== 'hidden') showing()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', flushDwell)
    window.addEventListener('pageshow', onPageShow)

    return () => {
      showViewRef.current = null
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', flushDwell)
      window.removeEventListener('pageshow', onPageShow)
      flushDwell()
    }
  }, [enabled, itemId])

  // The identity arrived (or changed) after the page was already visible: emit the view now.
  useEffect(() => {
    showViewRef.current?.()
  }, [accountId, exerciseId])
}

/**
 * features/channels/data/dataTestUtils.tsx
 * ---------------------------------------------------------------------------
 * TEST-ONLY helpers for the channels data hooks' specs (story 15): a fake
 * realtime connection, a manual animation-frame scheduler, a fresh
 * QueryClient wrapper and summary / frame builders. Never import from app code.
 */

import type { ReactNode } from 'react'
import { AxiosError } from 'axios'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { HubConnectionState } from '@/core/realtime/connection'
import type {
  RealtimeConnection,
  RealtimeEventHandler,
  RealtimeStateListener,
} from '@/core/realtime/connection'
import type {
  ChannelContentSummaryDto,
  ContentRetractedDto,
  ContentRevisedDto,
} from '../contract'
import type { FrameScheduler } from './useChannelStream'

export class FakeConnection implements RealtimeConnection {
  state: HubConnectionState = HubConnectionState.Connected
  private readonly handlers = new Map<string, Set<RealtimeEventHandler>>()
  private readonly listeners = new Set<RealtimeStateListener>()

  subscribe(eventName: string, handler: RealtimeEventHandler): () => void {
    const set = this.handlers.get(eventName) ?? new Set<RealtimeEventHandler>()
    set.add(handler)
    this.handlers.set(eventName, set)
    return () => {
      set.delete(handler)
    }
  }

  onStateChange(listener: RealtimeStateListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  start(): Promise<void> {
    return Promise.resolve()
  }

  stop(): Promise<void> {
    return Promise.resolve()
  }

  emit(eventName: string, payload: unknown): void {
    for (const handler of this.handlers.get(eventName) ?? []) handler(payload)
  }

  setState(state: HubConnectionState): void {
    this.state = state
    for (const listener of this.listeners) listener(state)
  }
}

export interface ManualFrames {
  readonly scheduleFrame: FrameScheduler
  readonly tick: () => void
}

export function manualFrames(): ManualFrames {
  let callbacks: (() => void)[] = []
  return {
    scheduleFrame: callback => {
      callbacks.push(callback)
      return () => {
        callbacks = callbacks.filter(c => c !== callback)
      }
    },
    tick: () => {
      const run = callbacks
      callbacks = []
      for (const callback of run) callback()
    },
  }
}

export function makeWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  })
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
  return { client, Wrapper }
}

export function axiosError(status: number, data: unknown = null): AxiosError {
  return new AxiosError('failed', String(status), undefined, undefined, {
    status,
    data,
    statusText: '',
    headers: {},
    config: {} as never,
  })
}

/** A promise settled by hand, to hold a request in flight. */
export function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => {
    resolve = r
  })
  return { promise, resolve }
}

let seq = 0

export function summary(
  overrides: Partial<ChannelContentSummaryDto> = {},
): ChannelContentSummaryDto {
  seq += 1
  const channelId = overrides.channelId ?? 'news'
  const outletSlug = overrides.outlet?.slug ?? 'newsline-7'
  return {
    id: `item-${seq}`,
    channelId,
    kind: 'article',
    outlet: { id: 'o-1', channelId, slug: outletSlug, name: 'Newsline 7', skinKey: 'newsline7' },
    slug: `story-${seq}`,
    permalink: `/${channelId}/${outletSlug}/story-${seq}`,
    state: 'published',
    headline: `Headline ${seq}`,
    dek: null,
    kicker: null,
    category: null,
    hero: null,
    publishedScenarioTime: '2026-12-02T14:05:00Z',
    updatedScenarioTime: null,
    featured: false,
    payload: {},
    ...overrides,
  }
}

export function revisedFrame(
  item: Pick<ChannelContentSummaryDto, 'id' | 'channelId' | 'permalink'>,
  overrides: Partial<ContentRevisedDto> = {},
): ContentRevisedDto {
  return {
    id: item.id,
    channelId: item.channelId,
    permalink: item.permalink,
    updatedScenarioTime: '2026-12-02T15:20:00Z',
    revisions: [],
    headline: 'Rewritten headline',
    dek: 'New dek',
    payload: {},
    ...overrides,
  }
}

export function retractedFrame(
  item: Pick<ChannelContentSummaryDto, 'id' | 'channelId' | 'permalink'>,
): ContentRetractedDto {
  return {
    id: item.id,
    channelId: item.channelId,
    permalink: item.permalink,
    retractedScenarioTime: '2026-12-02T16:00:00Z',
  }
}

/* eslint-disable react-refresh/only-export-components -- test-only fixtures beside the providers */
/**
 * features/portal/modules/socialStream/testUtils.tsx
 * ---------------------------------------------------------------------------
 * TEST-ONLY providers and fixtures for story 10: the participant contexts the portal
 * page gives a module, and posts/arrivals by a seeded persona. The feed read and the
 * arrival stream are stubbed by each test file at Social's module seam.
 */

import { useState, type ReactNode } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { SessionProvider } from '@/core/auth'
import { BrandTokensContext, type BrandTokens } from '@/features/participant-shell/brandTokens'
import { ShellContextProvider } from '@/features/participant-shell/mountContract'
import {
  PortalFrameEnvironmentProvider,
  type PortalFrameEnvironment,
} from '@/features/portal/layout'
import type { ParticipantPostView, Post } from '@/features/social'

const BRAND: BrandTokens = {
  name: 'Test Exercise',
  colors: { primary: '#2b5f75', accent: '#1d4ed8', surface: '#ffffff', onSurface: '#1c1c1c' },
}

export interface Click {
  readonly moduleId: string
  readonly contentId: string | undefined
}

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}

export function Providers(
  { children, clicks = [], variant = 'full' }: {
    readonly children: ReactNode
    readonly clicks?: Click[]
    /** `readOnly` is an observer mount: no stream (D1-011). */
    readonly variant?: 'full' | 'readOnly'
  },
) {
  const environment: PortalFrameEnvironment = {
    isChannelEnabled: () => true,
    channelsKnown: true,
    trackClick: (moduleId, target) => { clicks.push({ moduleId, contentId: target?.contentId }) },
  }
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  )
  return (
    <QueryClientProvider client={queryClient}>
      <ExerciseContextProvider>
        <SessionProvider>
          <BrandTokensContext.Provider value={BRAND}>
            <ShellContextProvider
              value={{ variant, scenarioNow: new Date('2033-09-04T16:00:00.000Z') }}
            >
              <MemoryRouter initialEntries={['/portal']}>
                <PortalFrameEnvironmentProvider value={environment}>
                  {children}
                  <Where />
                </PortalFrameEnvironmentProvider>
              </MemoryRouter>
            </ShellContextProvider>
          </BrandTokensContext.Provider>
        </SessionProvider>
      </ExerciseContextProvider>
    </QueryClientProvider>
  )
}

const at = (second: number) => new Date(Date.UTC(2033, 8, 4, 15, 0, second)).toISOString()

export function arrival(
  id: string,
  second: number,
  extra: Partial<ParticipantPostView> = {},
): ParticipantPostView {
  return {
    id,
    authorPersonaId: 'persona-fairhavenwater',
    text: `arrival ${id} #Water`,
    counts: { reply: 0, repost: 0, like: 0 },
    scenarioTime: at(second),
    ...extra,
  }
}

export function post(id: string, second: number, extra: Partial<Post> = {}): Post {
  return {
    ...arrival(id, second),
    exerciseId: 'ex-mock-0001',
    actingHumanId: 'human-x',
    createdWallClock: '2026-07-01T00:00:00.000Z',
    origin: 'participant',
    text: `post ${id} #Water`,
    ...extra,
  }
}

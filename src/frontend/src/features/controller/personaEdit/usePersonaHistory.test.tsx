/**
 * usePersonaHistory.test.tsx
 * S-3 (story 04 review fold): when Add / Generate cannot run for lack of exercise or session
 * context, the hook sets a visible error instead of failing silently.
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import { PERSONA_HISTORY_TEXT } from '../services/personaHistoryService'
import { usePersonaHistory } from './usePersonaHistory'

function wrapper({ children }: { readonly children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
}

describe('usePersonaHistory without context', () => {
  it('add sets a visible error and returns false', async () => {
    const { result } = renderHook(() => usePersonaHistory('persona-tbrandt41'), { wrapper })
    let ok = true
    await act(async () => {
      ok = await result.current.add([{ text: 'x', scenarioTime: '2033-08-10T14:00:00.000Z' }], false)
    })
    expect(ok).toBe(false)
    await waitFor(() => expect(result.current.error).toBe(PERSONA_HISTORY_TEXT.noContext))
  })

  it('generate sets a visible error too', async () => {
    const { result } = renderHook(() => usePersonaHistory('persona-tbrandt41'), { wrapper })
    await act(async () => {
      await result.current.generate({ count: 1, fromDaysAgo: 5, toDaysAgo: 1 })
    })
    expect(result.current.error).toBe(PERSONA_HISTORY_TEXT.noContext)
  })
})

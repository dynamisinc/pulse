/**
 * features/press/testing/conformance/brokenReads.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY (story 15). Holds a press page in its loading or failed STATE: the matching reads
 * hang or fail, everything else answers from the mock. Call before the page mounts;
 * `vi.restoreAllMocks` undoes it. Never import from app code.
 */

import { vi } from 'vitest'
import { api } from '@/core/services/api'
import { axiosError } from '@/features/channels/data/dataTestUtils'

/** `'hang'`: never answers. A number: fails with that status, a moment later. */
export type BrokenAnswer = 'hang' | number

export function breakReads(matches: (url: string) => boolean, answer: BrokenAnswer): void {
  const real = api.get.bind(api)
  vi.spyOn(api, 'get').mockImplementation((url, config) => {
    if (!matches(url)) return real(url, config)
    if (answer === 'hang') return new Promise<never>(() => {})
    return new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(axiosError(answer, { status: answer })), 20)
    })
  })
}

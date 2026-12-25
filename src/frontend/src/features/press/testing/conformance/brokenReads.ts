/**
 * features/press/testing/conformance/brokenReads.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY (story 15). Holds a press page in its loading, failed or empty STATE: the matching
 * reads hang, fail or answer nothing; everything else answers from the mock. Call before the page mounts;
 * `vi.restoreAllMocks` undoes it. Never import from app code.
 */

import { vi } from 'vitest'
import { api } from '@/core/services/api'
import { axiosError } from '@/features/channels/data/dataTestUtils'

/** `'hang'`: never answers. A number: fails with that status, a moment later. */
export type BrokenAnswer = 'hang' | number

/**
 * `hit` resolves once a matching URL has been requested: await it before looking for a loading
 * line, so a state that only looks like loading cannot pass for the held one.
 */
export function breakReads(
  matches: (url: string) => boolean,
  answer: BrokenAnswer,
): { readonly hit: Promise<void> } {
  const real = api.get.bind(api)
  let requested: () => void = () => {}
  const hit = new Promise<void>(resolve => { requested = resolve })
  vi.spyOn(api, 'get').mockImplementation((url, config) => {
    if (!matches(url)) return real(url, config)
    requested()
    if (answer === 'hang') return new Promise<never>(() => {})
    return new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(axiosError(answer, { status: answer })), 20)
    })
  })
  return { hit }
}

/** The public list answers with no releases. */
export function emptyList(): void {
  const real = api.get.bind(api)
  vi.spyOn(api, 'get').mockImplementation((url, config) => {
    if (url !== '/channels/press/content') return real(url, config)
    return Promise.resolve({
      data: { items: [], nextCursor: null },
      status: 200,
      statusText: 'OK',
      headers: {},
      config: {},
    })
  })
}

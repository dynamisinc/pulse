/**
 * features/press/testing/conformance/runnerZone.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY (story 15; COR-053). Importing this puts the RUNNER in a zone no exercise here uses,
 * so a time formatted in the browser's zone cannot pass for one in the exercise zone, whatever
 * machine or CI profile runs the suite. It relies on Vitest's defaults, `pool: 'forks'` (a worker
 * thread ignores a runtime `TZ`) and `isolate: true` (this module runs again for each importing
 * file, and `TZ` is restored after it). Each importing file asserts it took effect. Never import
 * from app code.
 */

import { afterAll, vi } from 'vitest'

export const RUNNER_ZONE = 'Asia/Kolkata'
/** `Date#getTimezoneOffset()` there: +05:30, no daylight saving. */
export const RUNNER_OFFSET_MINUTES = -330

vi.stubEnv('TZ', RUNNER_ZONE)
afterAll(() => {
  vi.unstubAllEnvs()
})

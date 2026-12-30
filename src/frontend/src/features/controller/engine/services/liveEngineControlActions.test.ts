/**
 * features/controller/engine/services/liveEngineControlActions.test.ts
 * ---------------------------------------------------------------------------
 * Covers the LIVE engine kill-switch actions (UAT engine-pause fix; ADP-042,
 * COR-001, COR-018):
 *  - `'stop'` POSTs `/engine/autonomy/kill-switch` with `mode: 'full-stop'`;
 *  - `'suggest-only'` POSTs the same endpoint with `mode: 'drop-to-suggest'`;
 *  - `'live'` POSTs `/engine/autonomy/restore` instead (no `mode` field — the
 *    ONLY way to lift the clamp);
 *  - every request body carries `actingHumanId` + `timeZone` and NO client
 *    `exerciseId` (COR-001 — scope is resolved server-side).
 *
 * `api.post` is mocked (`vi.mock('@/core/services/api')`, hoisted above
 * imports by Vitest) so no real network call is made.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setMode } from './liveEngineControlActions'

const postMock = vi.fn()

vi.mock('@/core/services/api', () => ({
  api: {
    post: (...args: unknown[]) => postMock(...args),
  },
}))

const CTX = { actingHumanId: 'human-controller-01', timeZone: 'America/New_York' }

describe('liveEngineControlActions.setMode', () => {
  // Reset between tests so a stale call can't satisfy a later toHaveBeenCalledWith
  // (which matches ANY prior call) and mask a wrong request.
  beforeEach(() => {
    postMock.mockReset()
  })

  it("'stop' POSTs the kill-switch endpoint with mode: 'full-stop'", async () => {
    postMock.mockResolvedValue({ data: {} })

    await setMode('stop', CTX)

    expect(postMock).toHaveBeenCalledWith('/engine/autonomy/kill-switch', {
      actingHumanId: 'human-controller-01',
      timeZone: 'America/New_York',
      mode: 'full-stop',
    })
  })

  it("'suggest-only' POSTs the kill-switch endpoint with mode: 'drop-to-suggest'", async () => {
    postMock.mockResolvedValue({ data: {} })

    await setMode('suggest-only', CTX)

    expect(postMock).toHaveBeenCalledWith('/engine/autonomy/kill-switch', {
      actingHumanId: 'human-controller-01',
      timeZone: 'America/New_York',
      mode: 'drop-to-suggest',
    })
  })

  it('ends a full stop at Suggest-only through its own endpoint, not the kill switch', async () => {
    postMock.mockResolvedValue({ data: {} })

    await setMode('suggest-only', { ...CTX, fromStop: true, ifStamp: 'press-1' })

    expect(postMock).toHaveBeenCalledTimes(1)
    expect(postMock).toHaveBeenCalledWith('/engine/autonomy/restore-to-suggest', {
      ...CTX,
      ifSafetyStamp: 'press-1',
    })
  })

  it.each([
    ['running', 'live'],
    ['clamped', 'suggest-only'],
    ['stopped', 'stop'],
    ['something new', undefined],
    [null, undefined],
  ])('resolves with the position the kill switch replaced: %s', async (previousPosture, expected) => {
    postMock.mockResolvedValue({ data: { previousPosture, safetyStamp: 'press-1' } })

    await expect(setMode('stop', CTX)).resolves.toEqual({
      replaced: expected,
      stamp: 'press-1',
    })
  })

  it("'live' POSTs the restore endpoint instead, with no mode field", async () => {
    postMock.mockResolvedValue({ data: {} })

    await setMode('live', CTX)

    expect(postMock).toHaveBeenCalledWith('/engine/autonomy/restore', {
      actingHumanId: 'human-controller-01',
      timeZone: 'America/New_York',
    })
  })

  it('resolves with nothing, when the server names no position, on a successful POST', async () => {
    postMock.mockResolvedValue({ data: { ok: true } })

    await expect(setMode('stop', CTX)).resolves.toEqual({ replaced: undefined, stamp: undefined })
  })

  it('rejects when the POST rejects (caller decides how to handle it)', async () => {
    postMock.mockRejectedValue(new Error('network down'))

    await expect(setMode('stop', CTX)).rejects.toThrow('network down')
  })
})

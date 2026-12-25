/**
 * Story 18 (#782): the gate against the `/session` body a shared view-only sign-in really gets
 * (`SessionDto.FromSession` over `SharedReadOnlyLoginService`'s issue: kind `readonly`, role
 * `participant`, an ephemeral id as both principal and acting human, no person, no persona, so
 * `personaId` is omitted), through the real `resolveSession`.
 */
import type { AxiosResponse } from 'axios'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveSession } from '@/core/auth'
import { api } from '@/core/services/api'
import { isSharedViewOnlySession } from './useKioskMode'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))

const SHARED_BODY = {
  exerciseId: '7f1c2b9e-4d2a-4c55-9a1d-0c6a5f0e8b11',
  personId: null,
  world: 'participant',
  scope: 'exercise',
  isLead: false,
  accountId: 'b4a7c9d0-1111-4222-8333-944455556666',
  role: 'participant',
  actingHumanId: 'b4a7c9d0-1111-4222-8333-944455556666',
  isReadOnly: true,
  expiresAt: '2099-10-29T19:32:00.1234567+00:00',
}

const originalAdapter = api.defaults.adapter
afterEach(() => { api.defaults.adapter = originalAdapter })

function serve(body: object): void {
  api.defaults.adapter = config => Promise.resolve(
    { data: body, status: 200, statusText: 'OK', headers: {}, config } as AxiosResponse,
  )
}

describe('the shared-login session and the kiosk gate', () => {
  it('admits the body the server sends', async () => {
    serve(SHARED_BODY)
    expect(isSharedViewOnlySession(await resolveSession())).toBe(true)
  })

  it('does not admit the same body when it may write', async () => {
    serve({ ...SHARED_BODY, isReadOnly: false })
    expect(isSharedViewOnlySession(await resolveSession())).toBe(false)
  })
})

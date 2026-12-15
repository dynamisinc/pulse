/** participantPasswordService (#576): live paths (api mocked) and the mock adapters. */
import { AxiosError, type AxiosResponse } from 'axios'
import { describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import {
  ParticipantPasswordError,
  requestParticipantPasswordReset,
  resetParticipantPassword,
} from './participantPasswordService'

vi.mock('@/core/services/api', () => ({ api: { post: vi.fn() } }))
vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
const mockPost = vi.mocked(api.post)

describe('participantPasswordService (live)', () => {
  it('forgot posts { email } to the participant endpoint', async () => {
    mockPost.mockResolvedValue({ status: 202, data: '' })
    await requestParticipantPasswordReset('d@x.test')
    expect(mockPost).toHaveBeenCalledWith(
      '/auth/participant/password/forgot',
      { email: 'd@x.test' },
      { _pulseSkipAuthAttach: true },
    )
  })

  it('reset throws status + code only (no body, no cause, no secrets)', async () => {
    const response = { status: 400, data: { error: 'password-too-short', echo: 'pw-secret' } } as AxiosResponse
    mockPost.mockRejectedValue(new AxiosError('x', undefined, undefined, undefined, response))
    const caught = await resetParticipantPassword({ token: 'tok-secret', newPassword: 'pw-secret' })
      .catch((e: unknown) => e)
    expect(caught).toBeInstanceOf(ParticipantPasswordError)
    expect((caught as ParticipantPasswordError).status).toBe(400)
    expect((caught as ParticipantPasswordError).code).toBe('password-too-short')
    expect(JSON.stringify(caught)).not.toMatch(/secret/)
    expect((caught as Error).cause).toBeUndefined()
  })
})

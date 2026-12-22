/** forgotPasswordService (#576): body shape, status-only errors, and the mock path. */
import { AxiosError, type AxiosResponse } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/core/services/api'
import { ForgotPasswordError, requestStaffPasswordReset } from './forgotPasswordService'

vi.mock('@/core/services/api', () => ({ api: { post: vi.fn() } }))
vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
const mockPost = vi.mocked(api.post)

beforeEach(() => {
  mockPost.mockReset()
})

describe('requestStaffPasswordReset', () => {
  it('posts { email, orgSlug } and resolves void on 202', async () => {
    mockPost.mockResolvedValue({ status: 202, data: '' })
    await expect(
      requestStaffPasswordReset({ email: 'a@b.org', orgSlug: 'acme' }),
    ).resolves.toBeUndefined()
    expect(mockPost).toHaveBeenCalledWith(
      '/auth/password/forgot',
      { email: 'a@b.org', orgSlug: 'acme' },
      { _pulseSkipAuthAttach: true },
    )
  })

  it('throws a status-only error that never carries the body or the email', async () => {
    const response = { status: 429, data: { detail: 'a@b.org locked' } } as AxiosResponse
    mockPost.mockRejectedValue(new AxiosError('x', undefined, undefined, undefined, response))
    let caught: unknown
    try {
      await requestStaffPasswordReset({ email: 'a@b.org' })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ForgotPasswordError)
    expect((caught as ForgotPasswordError).status).toBe(429)
    expect(JSON.stringify(caught)).not.toContain('a@b.org')
    expect((caught as Error).cause).toBeUndefined()
  })
})

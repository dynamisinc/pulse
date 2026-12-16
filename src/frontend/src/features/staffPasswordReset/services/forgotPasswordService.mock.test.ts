/** forgotPasswordService mock path (USE_MOCK_DATA): 202 for anyone, 429 for the sentinel. */
import { describe, expect, it } from 'vitest'
import {
  ForgotPasswordError,
  MOCK_FORGOT_RATE_LIMITED_EMAIL,
  requestStaffPasswordReset,
} from './forgotPasswordService'

describe('requestStaffPasswordReset (mock data)', () => {
  it('answers 202 for any email without a network call', async () => {
    await expect(requestStaffPasswordReset({ email: 'anyone@example.test' })).resolves.toBeUndefined()
  })

  it('answers 429 for the rate-limit sentinel', async () => {
    const caught = await requestStaffPasswordReset({ email: MOCK_FORGOT_RATE_LIMITED_EMAIL })
      .catch((e: unknown) => e)
    expect(caught).toBeInstanceOf(ForgotPasswordError)
    expect((caught as ForgotPasswordError).status).toBe(429)
  })
})

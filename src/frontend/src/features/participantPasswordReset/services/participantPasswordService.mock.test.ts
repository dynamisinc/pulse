/** participantPasswordService mock path (USE_MOCK_DATA is on under Vitest/dev). */
import { describe, expect, it } from 'vitest'
import {
  MOCK_PARTICIPANT_INVALID_TOKEN,
  MOCK_PARTICIPANT_RATE_LIMITED_EMAIL,
  ParticipantPasswordError,
  requestParticipantPasswordReset,
  resetParticipantPassword,
} from './participantPasswordService'

describe('participantPasswordService (mock data)', () => {
  it('forgot answers 202 for anyone and 429 for the sentinel', async () => {
    await expect(requestParticipantPasswordReset('a@b.test')).resolves.toBeUndefined()
    const caught = await requestParticipantPasswordReset(MOCK_PARTICIPANT_RATE_LIMITED_EMAIL)
      .catch((e: unknown) => e)
    expect((caught as ParticipantPasswordError).status).toBe(429)
  })

  it('reset answers 204, invalid-token for the sentinel token, too-short under 8', async () => {
    await expect(resetParticipantPassword({ token: 't', newPassword: 'long-enough' }))
      .resolves.toBeUndefined()
    const invalid = await resetParticipantPassword({
      token: MOCK_PARTICIPANT_INVALID_TOKEN,
      newPassword: 'long-enough',
    }).catch((e: unknown) => e)
    expect((invalid as ParticipantPasswordError).code).toBe('invalid-token')
    const short = await resetParticipantPassword({ token: 't', newPassword: 'short' })
      .catch((e: unknown) => e)
    expect((short as ParticipantPasswordError).code).toBe('password-too-short')
  })
})

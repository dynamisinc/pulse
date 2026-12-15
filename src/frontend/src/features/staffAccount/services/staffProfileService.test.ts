/**
 * staffProfileService.test.ts — story 31 (#886): the own-profile seam's wire shape and error mapping.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, AxiosHeaders } from 'axios'
import { api } from '@/core/services/api'
import { getStaffProfile, StaffProfileError, updateStaffDisplayName } from './staffProfileService'

afterEach(() => vi.restoreAllMocks())

function axiosFailure(status: number, data: unknown): AxiosError {
  const config = { headers: new AxiosHeaders() }
  return new AxiosError('failed', 'ERR_BAD_REQUEST', config, undefined, {
    status, statusText: '', headers: {}, config, data,
  })
}

describe('staffProfileService', () => {
  it('GETs /staff/me and reads the profile', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: { displayName: 'Jane', dynamisLinked: true } })
    await expect(getStaffProfile()).resolves.toEqual({ displayName: 'Jane', dynamisLinked: true })
    expect(get).toHaveBeenCalledWith('/staff/me')
  })

  it('PATCHes /staff/me with only the display name (never an id)', async () => {
    const patch = vi.spyOn(api, 'patch').mockResolvedValue({ data: { displayName: 'Jo', dynamisLinked: false } })
    await expect(updateStaffDisplayName('Jo')).resolves.toEqual({ displayName: 'Jo', dynamisLinked: false })
    expect(patch).toHaveBeenCalledWith('/staff/me', { displayName: 'Jo' })
  })

  it('maps a server refusal to status + code', async () => {
    vi.spyOn(api, 'patch').mockRejectedValue(axiosFailure(400, { error: 'invalid-display-name' }))
    const failure = await updateStaffDisplayName('').catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(StaffProfileError)
    expect(failure).toMatchObject({ status: 400, code: 'invalid-display-name' })
  })

  it('refuses a malformed answer', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: { name: 'nope' } })
    await expect(getStaffProfile()).rejects.toBeInstanceOf(StaffProfileError)
  })
})

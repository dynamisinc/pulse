/** orgPeopleService: wire shape of the three calls and error mapping (story 19, #574). */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError } from 'axios'
import { api } from '@/core/services/api'
import {
  deleteOrgPerson,
  inviteExistingOrgPerson,
  inviteOrgPerson,
  issuePasswordResetLink,
  listOrgPeople,
  OrgPeopleError,
  updateOrgPerson,
  updateOrgPersonEmail,
  updateOrgPersonName,
} from './orgPeopleService'

vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), patch: vi.fn(), post: vi.fn(), delete: vi.fn() } }))

beforeEach(() => vi.resetAllMocks())

describe('orgPeopleService', () => {
  it('lists with paging params and omits an empty search', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { items: [], page: 2, pageSize: 25, total: 0 } })
    await listOrgPeople({ search: '', page: 2, pageSize: 25 })
    expect(api.get).toHaveBeenCalledWith('/org/people', { params: { page: 2, pageSize: 25 } })
    await listOrgPeople({ search: 'ada', page: 1, pageSize: 25 })
    expect(api.get).toHaveBeenLastCalledWith('/org/people', { params: { page: 1, pageSize: 25, search: 'ada' } })
  })

  it('patches exactly the given body at the encoded id', async () => {
    vi.mocked(api.patch).mockResolvedValue({ data: {} })
    await updateOrgPerson('a/b', { disabled: true })
    expect(api.patch).toHaveBeenCalledWith('/org/people/a%2Fb', { disabled: true })
  })

  it('patches the display name alone at the encoded id (#884)', async () => {
    vi.mocked(api.patch).mockResolvedValue({ data: { id: 'a/b' } })
    await updateOrgPersonName('a/b', 'New Name')
    expect(api.patch).toHaveBeenCalledWith('/org/people/a%2Fb', { displayName: 'New Name' })
  })

  it('patches the email alone at the encoded id and surfaces the code (#884)', async () => {
    vi.mocked(api.patch).mockResolvedValue({ data: { id: 'a/b' } })
    await updateOrgPersonEmail('a/b', 'n@x.org')
    expect(api.patch).toHaveBeenCalledWith('/org/people/a%2Fb', { email: 'n@x.org' })
    vi.mocked(api.patch).mockRejectedValue(
      new AxiosError('x', '409', undefined, undefined, {
        status: 409, data: { error: 'email-in-use' }, statusText: '', headers: {}, config: {} as never,
      }),
    )
    await expect(updateOrgPersonEmail('p', 'n@x.org')).rejects.toMatchObject({ status: 409, code: 'email-in-use' })
  })

  it('returns the reset url while email is off', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: { resetUrl: 'https://x/staff/reset#token=t', emailed: false } })
    expect(await issuePasswordResetLink('p1')).toEqual({ resetUrl: 'https://x/staff/reset#token=t', emailed: false })
    expect(api.post).toHaveBeenCalledWith('/org/people/p1/password-reset')
  })

  it('returns no url and the emailed flag once a mailer is configured (#895)', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: { resetUrl: null, emailed: true } })
    expect(await issuePasswordResetLink('p1')).toEqual({ resetUrl: null, emailed: true })
  })

  it('wraps non-axios failures without leaking detail', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('boom'))
    await expect(listOrgPeople({ search: '', page: 1, pageSize: 25 })).rejects.toBeInstanceOf(OrgPeopleError)
  })

  it('invites with email and displayName and returns the link result', async () => {
    vi.mocked(api.post).mockResolvedValue({
      data: { personId: 'p9', inviteUrl: 'https://x/staff/invite#token=t', emailed: false, created: true },
    })
    const result = await inviteOrgPerson({ email: 'a@b.org', displayName: 'Ann' })
    expect(api.post).toHaveBeenCalledWith('/org/people/invite', { email: 'a@b.org', displayName: 'Ann' })
    expect(result).toEqual({
      personId: 'p9', inviteUrl: 'https://x/staff/invite#token=t', emailed: false, created: true,
    })
  })

  it('invites an existing person at the encoded id with the email only (#849)', async () => {
    vi.mocked(api.post).mockResolvedValue({
      data: { personId: 'a/b', inviteUrl: 'https://x/staff/invite#token=t', emailed: false, created: false },
    })
    const result = await inviteExistingOrgPerson({ personId: 'a/b', email: 'a@b.org' })
    expect(api.post).toHaveBeenCalledWith('/org/people/a%2Fb/invite', { email: 'a@b.org' })
    expect(result).toEqual({
      personId: 'a/b', inviteUrl: 'https://x/staff/invite#token=t', emailed: false, created: false,
    })
  })

  it('accepts inviteUrl null only for a reused person (email-only once a mailer exists, #862)', async () => {
    const reused = { personId: 'p', inviteUrl: null, emailed: true, created: false }
    vi.mocked(api.post).mockResolvedValueOnce({ data: reused })
    expect(await inviteExistingOrgPerson({ personId: 'p', email: 'a@b.org' })).toEqual(reused)
    vi.mocked(api.post).mockResolvedValueOnce({ data: reused })
    expect(await inviteOrgPerson({ email: 'a@b.org', displayName: 'Ann' })).toEqual(reused)
    // A newly created person always carries a link.
    vi.mocked(api.post).mockResolvedValueOnce({
      data: { personId: 'p', inviteUrl: null, emailed: true, created: true },
    })
    await expect(inviteOrgPerson({ email: 'a@b.org', displayName: 'Ann' })).rejects.toBeInstanceOf(OrgPeopleError)
  })

  it('carries status and code on a by-id invite failure and rejects a body without a link', async () => {
    const error = new AxiosError('x')
    error.response = { status: 409, data: { error: 'email-in-use' } } as never
    vi.mocked(api.post).mockRejectedValueOnce(error)
    const caught = await inviteExistingOrgPerson({ personId: 'p', email: 'a@b.org' }).catch((e: unknown) => e)
    expect(caught).toBeInstanceOf(OrgPeopleError)
    expect((caught as OrgPeopleError).status).toBe(409)
    expect((caught as OrgPeopleError).code).toBe('email-in-use')
    vi.mocked(api.post).mockResolvedValueOnce({ data: { personId: 'p' } })
    await expect(inviteExistingOrgPerson({ personId: 'p', email: 'a@b.org' })).rejects.toBeInstanceOf(OrgPeopleError)
  })

  it('carries status and code on an invite failure and rejects a body without a link', async () => {
    const error = new AxiosError('x')
    error.response = { status: 409, data: { error: 'already-active' } } as never
    vi.mocked(api.post).mockRejectedValueOnce(error)
    const caught = await inviteOrgPerson({ email: 'a@b.org', displayName: 'Ann' }).catch((e: unknown) => e)
    expect(caught).toBeInstanceOf(OrgPeopleError)
    expect((caught as OrgPeopleError).status).toBe(409)
    expect((caught as OrgPeopleError).code).toBe('already-active')
    vi.mocked(api.post).mockResolvedValueOnce({ data: { personId: 'p' } })
    await expect(inviteOrgPerson({ email: 'a@b.org', displayName: 'Ann' })).rejects.toBeInstanceOf(OrgPeopleError)
  })

  it('deletes at the encoded id and surfaces status and code on failure (#885)', async () => {
    vi.mocked(api.delete).mockResolvedValue({ status: 204 })
    await expect(deleteOrgPerson('a/b')).resolves.toBeUndefined()
    expect(api.delete).toHaveBeenCalledWith('/org/people/a%2Fb')
    const error = new AxiosError('x')
    error.response = { status: 409, data: { error: 'last-planner' } } as never
    vi.mocked(api.delete).mockRejectedValueOnce(error)
    await expect(deleteOrgPerson('p')).rejects.toMatchObject({ status: 409, code: 'last-planner' })
  })
})

/**
 * features/orgDirectory/services/orgPeopleService.ts
 * ---------------------------------------------------------------------------
 * Data seam for the org people directory (identity-auth-roles story 19, #574). Live calls only
 * through the shared axios client (the backend slice exists; no mock flip point is needed).
 *
 *   GET   /api/org/people?search=&page=&pageSize=   -> { items, page, pageSize, total }
 *         400 { error: 'invalid-paging' | 'search-too-long' }
 *   PATCH /api/org/people/{id}
 *         { isOrgAdmin } | { disabled } | { displayName } | { email } -> OrgPerson
 *         (#884: a name or email edit; an email change signs the person out and voids unused links)
 *         400 invalid-request | invalid-display-name | invalid-email; 409 email-in-use |
 *         target-is-org-admin (another admin's email) | concurrent-change; 404 bare;
 *         409 last-org-admin | cannot-disable-self |
 *         person-has-no-password (#848: a grant waits until the person has set a password)
 *   POST  /api/org/people/{id}/password-reset (#576, #895)     -> { resetUrl | null, emailed }
 *         404 bare; 409 target-is-org-admin | person-disabled; 503 reset-link-unavailable
 *
 *   POST  /api/org/people/invite { email, displayName } (#575b)
 *     -> { personId, inviteUrl, emailed, created }
 *        (inviteUrl is null for a reused person, created: false, once a mailer is configured)
 *         400 invalid-email | invalid-display-name; 409 already-active | person-disabled |
 *         target-is-org-admin; 503 invite-link-unavailable
 *
 *   POST  /api/org/people/{id}/invite { email } (#849: invite an existing person, set their email)
 *     -> { personId, inviteUrl, emailed, created: false }
 *        (inviteUrl is null once a mailer is configured: email only, CR-001)
 *         400 invalid-email; 404 bare; 409 email-in-use | email-mismatch | already-active |
 *         person-disabled | target-is-org-admin; 503 invite-link-unavailable
 *
 *   DELETE /api/org/people/{id} (#885) -> 204; 404 bare; 403; 409 cannot-delete-self |
 *         target-is-org-admin | last-planner | concurrent-change
 *
 * Every route is org-admin only; the tenant is the caller's own, resolved server-side (never sent).
 * The reset link is a one-time credential: it is returned to the caller, never logged, stored or
 * put in an error message. STAFF world, no UI.
 */

import axios from 'axios'
import { api } from '@/core/services/api'
import type {
  OrgInviteExistingRequest,
  OrgInviteRequest,
  OrgInviteResult,
  OrgPeoplePage,
  OrgPeopleQuery,
  OrgPerson,
  OrgPersonPatch,
  PasswordResetResult,
} from '../types'

const PEOPLE_ENDPOINT = '/org/people'

/** Transport-agnostic failure: HTTP `status` (undefined = no response) + server `code`. */
export class OrgPeopleError extends Error {
  readonly status?: number
  readonly code?: string

  constructor(message: string, init: { status?: number; code?: string } = {}) {
    super(message)
    this.name = 'OrgPeopleError'
    this.status = init.status
    this.code = init.code
  }
}

function readCode(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const code = (data as Record<string, unknown>).error
  return typeof code === 'string' && code.length > 0 ? code : undefined
}

function toError(error: unknown, what: string): OrgPeopleError {
  if (axios.isAxiosError(error)) {
    return new OrgPeopleError(`${what} failed`, {
      status: error.response?.status,
      code: readCode(error.response?.data),
    })
  }
  return new OrgPeopleError(`${what} failed`)
}

function personEndpoint(personId: string): string {
  return `${PEOPLE_ENDPOINT}/${encodeURIComponent(personId)}`
}

/** Lists one page of the caller's organization's people. */
export async function listOrgPeople(query: OrgPeopleQuery): Promise<OrgPeoplePage> {
  try {
    const params: Record<string, string | number> = { page: query.page, pageSize: query.pageSize }
    if (query.search.length > 0) params.search = query.search
    const response = await api.get<OrgPeoplePage>(PEOPLE_ENDPOINT, { params })
    return response.data
  } catch (error) {
    throw toError(error, 'Listing people')
  }
}

/** Grants/revokes org admin or disables/enables one person. Returns the updated person. */
export async function updateOrgPerson(personId: string, patch: OrgPersonPatch): Promise<OrgPerson> {
  try {
    const response = await api.patch<OrgPerson>(personEndpoint(personId), patch)
    return response.data
  } catch (error) {
    throw toError(error, 'Updating the person')
  }
}

/** Renames one person (#884). A name change revokes nothing. Returns the updated person. */
export async function updateOrgPersonName(
  personId: string,
  displayName: string,
): Promise<OrgPerson> {
  return updateOrgPerson(personId, { displayName })
}

/**
 * Changes one person's sign-in email (#884). The server signs them out everywhere and cancels any
 * unused invite or reset link; the password is kept. Returns the updated person.
 */
export async function updateOrgPersonEmail(personId: string, email: string): Promise<OrgPerson> {
  return updateOrgPerson(personId, { email })
}

/**
 * Issues a one-time password-reset link for a person. With no mailer the link comes back once
 * (copy-link flow); with a mailer it is emailed only and `resetUrl` is null (#895 W-001).
 */
export async function issuePasswordResetLink(personId: string): Promise<PasswordResetResult> {
  try {
    const response = await api.post<{ resetUrl?: string | null; emailed?: boolean }>(
      `${personEndpoint(personId)}/password-reset`,
    )
    return { resetUrl: response.data.resetUrl ?? null, emailed: response.data.emailed === true }
  } catch (error) {
    throw toError(error, 'Issuing the reset link')
  }
}

/**
 * Invites a person by email (copy-link flow; email is off).
 * The link is returned once, never logged.
 */
export async function inviteOrgPerson(request: OrgInviteRequest): Promise<OrgInviteResult> {
  try {
    const response = await api.post<OrgInviteResult>(`${PEOPLE_ENDPOINT}/invite`, {
      email: request.email,
      displayName: request.displayName,
    })
    return readInviteResult(response.data)
  } catch (error) {
    if (error instanceof OrgPeopleError) throw error
    throw toError(error, 'Inviting the person')
  }
}

/**
 * Invites an EXISTING person by id, setting their email when none is on file (#849). The person
 * keeps their enrollments. The link is returned once, never logged.
 */
export async function inviteExistingOrgPerson(
  request: OrgInviteExistingRequest,
): Promise<OrgInviteResult> {
  try {
    const response = await api.post<OrgInviteResult>(`${personEndpoint(request.personId)}/invite`, {
      email: request.email,
    })
    return readInviteResult(response.data)
  } catch (error) {
    if (error instanceof OrgPeopleError) throw error
    throw toError(error, 'Inviting the person')
  }
}

/**
 * Validates an invite body. A REUSED person (`created: false`, both routes) gets `inviteUrl: null`
 * once a mailer is configured (email only, CR-001, #862); a newly created person always has a link.
 */
function readInviteResult(body: unknown): OrgInviteResult {
  const data = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  const link = data.inviteUrl
  const linkOk = typeof link === 'string' ? link.length > 0 : link === null && data.created === false
  if (typeof data.personId !== 'string' || !linkOk) {
    throw new OrgPeopleError('Inviting the person failed')
  }
  return {
    personId: data.personId,
    inviteUrl: typeof link === 'string' ? link : null,
    emailed: data.emailed === true,
    created: data.created === true,
  }
}

/**
 * Deletes one person (#885, soft delete server-side; history stays). 204 on success.
 * 404 (not found / already deleted); 403 (caller lost org admin); 409 cannot-delete-self |
 * target-is-org-admin | last-planner | concurrent-change.
 */
export async function deleteOrgPerson(personId: string): Promise<void> {
  try {
    await api.delete(personEndpoint(personId))
  } catch (error) {
    throw toError(error, 'Deleting the person')
  }
}

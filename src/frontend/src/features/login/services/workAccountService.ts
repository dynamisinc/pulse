/**
 * The browser's half of staff sign-in with a work account (Microsoft and the like).
 *
 * This tab keeps a random value and sends only its hash. The ticket that comes back works together
 * with that value, so it signs in nobody but the browser that began. Neither is ever logged.
 */

import type { AxiosRequestConfig } from 'axios'
import { api, type PulseRequestFlags } from '@/core/services/api'
import {
  postOrgLogin,
  toStaffSignInError,
  type StaffOrgChooseRequest,
  type StaffOrgLoginResponse,
} from './staffSignInService'

const STORAGE_KEY = 'pulse.workAccountSignIn'

/** Before sign-in: a token left from another session would only get the request refused. */
const NO_TOKEN: AxiosRequestConfig & PulseRequestFlags = { _pulseSkipAuthAttach: true }

/** A way to sign in, for one button. */
export interface WorkAccountMethod {
  readonly key: string
  readonly displayName: string
}

/** What this tab keeps while the person is at their identity provider. */
export interface PendingWorkAccountSignIn {
  readonly verifier: string
  /** From the `/o/:slug` address they began at. */
  readonly orgSlug?: string
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')
}

/** The ways to sign in here. Empty where work accounts are off. */
export async function listWorkAccountMethods(): Promise<readonly WorkAccountMethod[]> {
  const { data } = await api.get<unknown>('/auth/sso/methods', NO_TOKEN)
  return Array.isArray(data) ? (data as WorkAccountMethod[]) : []
}

/** Keeps the random value in this tab, and answers the identity provider's address to open. */
export async function beginWorkAccountSignIn(provider: string, orgSlug?: string): Promise<string> {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)))
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  try {
    const { data } = await api.post<{ url: string }>(
      '/auth/sso/start', { provider, challenge: base64Url(new Uint8Array(hash)) }, NO_TOKEN)
    const pending: PendingWorkAccountSignIn = { verifier, ...(orgSlug ? { orgSlug } : {}) }
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(pending))
    return data.url
  } catch (error) {
    throw toStaffSignInError(error, 'Could not reach the sign-in service.')
  }
}

/** What this tab kept, if it began a sign-in. */
export function readPendingWorkAccountSignIn(): PendingWorkAccountSignIn | null {
  try {
    const pending = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as
      PendingWorkAccountSignIn | null
    return typeof pending?.verifier === 'string' ? pending : null
  } catch {
    return null
  }
}

export function forgetPendingWorkAccountSignIn(): void {
  sessionStorage.removeItem(STORAGE_KEY)
}

/**
 * Exchanges the ticket for a session, or for the organizations to choose from. Sent without any
 * stored token. Throws `StaffSignInError`: 401 for a ticket that is too old or not this browser's,
 * 403 for somebody who has no staff account here.
 */
export async function completeWorkAccountSignIn(
  ticket: string, pending: PendingWorkAccountSignIn,
): Promise<StaffOrgLoginResponse> {
  return postOrgLogin('/auth/sso/complete', { ticket, ...pending }, 'completeWorkAccount', NO_TOKEN)
}

/** The organization they picked, after a work account that is staff in several. */
export async function chooseWorkAccountOrganization(
  choice: StaffOrgChooseRequest,
): Promise<StaffOrgLoginResponse> {
  return postOrgLogin('/auth/staff/login/choose', choice, 'chooseWorkAccountOrganization', NO_TOKEN)
}

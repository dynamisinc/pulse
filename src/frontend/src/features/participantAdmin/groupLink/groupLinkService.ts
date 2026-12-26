/**
 * features/participantAdmin/groupLink/groupLinkService.ts
 * ---------------------------------------------------------------------------
 * The data seam for the staff "Group link" panel (feature: easy-login, story 15):
 *
 *   GET  /staff/group-link            POST /staff/group-link          (create; idempotent)
 *   PUT  /staff/group-link {open?, maxGuests?}                        (close, reopen, limit)
 *   POST /staff/group-link/replace                                    (new address)
 *
 * Every call answers the whole `GroupLinkStatusDto`. Planner or controller; the server scopes
 * the exercise, so no request carries an exercise id (COR-001). Nothing is logged, and a
 * failure keeps the status and the server's reason only.
 *
 * World: STAFF. No UI.
 */

import axios, { type AxiosRequestConfig, type AxiosResponse } from 'axios'
import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { groupLinkMockAdapter } from './groupLinkMocks'
import type { GroupLinkDto, GroupLinkStatusDto, GroupLinkUpdate } from './types'

const ENDPOINT = '/staff/group-link'

const config = (): AxiosRequestConfig => (USE_MOCK_DATA ? { adapter: groupLinkMockAdapter } : {})

export class GroupLinkError extends Error {
  /** `undefined`: the server did not answer. */
  readonly status?: number
  readonly serverMessage?: string

  constructor(status?: number, serverMessage?: string) {
    super('The group link request failed.')
    this.name = 'GroupLinkError'
    this.status = status
    this.serverMessage = serverMessage
  }
}

const text = (value: unknown) => (typeof value === 'string' ? value : undefined)

function parseLink(value: unknown): GroupLinkDto | null {
  if (typeof value !== 'object' || value === null) return null
  const raw = value as Record<string, unknown>
  const { state, joinedCount, maxGuests, issuedAt, expiresAt } = raw
  if (state !== 'open' && state !== 'closed' && state !== 'expired') return null
  if (typeof joinedCount !== 'number' || typeof maxGuests !== 'number') return null
  if (typeof issuedAt !== 'string' || typeof expiresAt !== 'string') return null
  return {
    state,
    joinUrl: text(raw.joinUrl),
    qrSvgDataUri: text(raw.qrSvgDataUri),
    needsReplace: raw.needsReplace === true,
    joinedCount,
    maxGuests,
    issuedAt,
    expiresAt,
  }
}

/** The answer when it has the contract's shape, else `null` (an HTML page, an older server). */
export function parseGroupLinkStatus(value: unknown): GroupLinkStatusDto | null {
  if (typeof value !== 'object' || value === null) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.enabled !== 'boolean') return null
  const link = raw.link == null ? undefined : parseLink(raw.link)
  if (link === null) return null
  const block = raw.exerciseBlock
  return {
    enabled: raw.enabled,
    joinLinksAvailable: raw.joinLinksAvailable === true,
    exerciseBlock: block === 'notOpenYet' || block === 'ended' ? block : undefined,
    link,
  }
}

async function call(request: Promise<AxiosResponse<unknown>>): Promise<GroupLinkStatusDto> {
  let status: GroupLinkStatusDto | null
  try {
    status = parseGroupLinkStatus((await request).data)
  } catch (error) {
    if (!axios.isAxiosError(error)) throw new GroupLinkError()
    const body = error.response?.data as { detail?: unknown } | undefined
    throw new GroupLinkError(error.response?.status, text(body?.detail)?.slice(0, 300))
  }
  if (status === null) throw new GroupLinkError(200)
  return status
}

export const getGroupLink = () => call(api.get<unknown>(ENDPOINT, config()))

export const createGroupLink = () => call(api.post<unknown>(ENDPOINT, undefined, config()))

export const updateGroupLink = (update: GroupLinkUpdate) =>
  call(api.put<unknown>(ENDPOINT, update, config()))

export const replaceGroupLink = () => call(api.post<unknown>(`${ENDPOINT}/replace`, undefined, config()))

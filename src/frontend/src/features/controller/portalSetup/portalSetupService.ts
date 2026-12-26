/**
 * features/controller/portalSetup/portalSetupService.ts
 * ---------------------------------------------------------------------------
 * The one seam between the portal setup console and the API (exercise-portal story 16, PC-4):
 *
 *   GET | PUT               /portal/config             (story 03)
 *   GET | POST              /portal/resources          (story 04; a staff session gets staff rows)
 *   PUT | DELETE            /portal/resources/{id}
 *   POST                    /portal/resources/reorder
 *   POST                    /portal/filler/seed        (story 21; the starter stories, no body)
 *   GET                     /channel-nav-config        (which source channels are enabled)
 *
 * Every read is checked by a PC-3 runtime guard and fails closed. Nothing sends an exercise id:
 * the server scopes by session (COR-001, XC-001). In mock mode the same requests go through the
 * shared axios client with `portalSetupMockAdapter`. STAFF world, no UI.
 *
 * The channel list is read with this feature's own guard on purpose: the participant shell's
 * fetcher is participant-world code, which a staff surface must not import.
 */

import axios, { type AxiosRequestConfig } from 'axios'
import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import {
  isPortalConfigStaffDto,
  isPortalResourceStaffDto,
  isPortalResourceStaffList,
  type PortalConfigStaffDto,
  type PortalConfigWriteRequest,
  type PortalResourceWriteRequest,
} from '@/features/portal/contract'
import { portalSetupMockAdapter } from './portalSetupMock'
import {
  PortalSetupError,
  type FillerSeedResult,
  type PortalSetupErrorKind,
  type StaffResource,
} from './types'

const CONFIG = '/portal/config'
const RESOURCES = '/portal/resources'

const FALLBACK: Record<PortalSetupErrorKind, string> = {
  invalid: 'The server refused these values.',
  conflict: 'Changed by someone else.',
  notFound: 'It no longer exists. Someone else may have deleted it.',
  forbidden: 'Your role cannot make this change.',
  unauthorized: 'Your staff session has ended. Sign in again.',
  failed: 'Something went wrong. Try again.',
}

const KIND_BY_STATUS: Readonly<Record<number, PortalSetupErrorKind>> = {
  400: 'invalid',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'notFound',
  409: 'conflict',
  413: 'invalid',
}

function toError(error: unknown): PortalSetupError {
  if (error instanceof PortalSetupError) return error
  if (!axios.isAxiosError(error)) return new PortalSetupError('failed', FALLBACK.failed)
  const status = error.response?.status
  const kind = (status !== undefined ? KIND_BY_STATUS[status] : undefined) ?? 'failed'
  if (status === 413) return new PortalSetupError(kind, 'This is too large to save.')
  // The server's ProblemDetails `detail` is readable text; role refusals get our own words.
  const data: unknown = error.response?.data
  const raw = typeof data === 'object' && data !== null && 'detail' in data
    ? (data as { detail?: unknown }).detail
    : undefined
  const detail = typeof raw === 'string' && raw.length > 0 ? raw : undefined
  const useDetail = kind === 'invalid' || kind === 'conflict'
  return new PortalSetupError(kind, (useDetail ? detail : undefined) ?? FALLBACK[kind], detail)
}

function transport(): AxiosRequestConfig | undefined {
  return USE_MOCK_DATA ? { adapter: portalSetupMockAdapter } : undefined
}

async function call<T>(
  request: () => Promise<{ data: unknown }>,
  guard: (value: unknown) => value is T,
): Promise<T> {
  let data: unknown
  try {
    data = (await request()).data
  } catch (error) {
    throw toError(error)
  }
  if (!guard(data)) {
    throw new PortalSetupError('failed', 'The server answered in an unexpected shape.')
  }
  return data
}

function isStoredMediaId(row: object): boolean {
  const { mediaAssetId } = row as { mediaAssetId?: unknown }
  return mediaAssetId === undefined || mediaAssetId === null || typeof mediaAssetId === 'string'
}

function isStaffResource(value: unknown): value is StaffResource {
  return isPortalResourceStaffDto(value) && isStoredMediaId(value)
}

function isStaffResourceList(value: unknown): value is readonly StaffResource[] {
  return isPortalResourceStaffList(value) && value.every(isStoredMediaId)
}

export function getPortalConfig(): Promise<PortalConfigStaffDto> {
  return call(() => api.get<unknown>(CONFIG, transport()), isPortalConfigStaffDto)
}

export function putPortalConfig(body: PortalConfigWriteRequest): Promise<PortalConfigStaffDto> {
  return call(() => api.put<unknown>(CONFIG, body, transport()), isPortalConfigStaffDto)
}

export function listResources(): Promise<readonly StaffResource[]> {
  return call(() => api.get<unknown>(RESOURCES, transport()), isStaffResourceList)
}

export function createResource(body: PortalResourceWriteRequest): Promise<StaffResource> {
  return call(() => api.post<unknown>(RESOURCES, body, transport()), isStaffResource)
}

export function updateResource(
  id: string,
  body: PortalResourceWriteRequest,
): Promise<StaffResource> {
  const url = `${RESOURCES}/${encodeURIComponent(id)}`
  return call(() => api.put<unknown>(url, body, transport()), isStaffResource)
}

export async function deleteResource(id: string): Promise<void> {
  try {
    await api.delete(`${RESOURCES}/${encodeURIComponent(id)}`, transport())
  } catch (error) {
    throw toError(error)
  }
}

export function reorderResources(
  orderedIds: readonly string[],
): Promise<readonly StaffResource[]> {
  return call(
    () => api.post<unknown>(`${RESOURCES}/reorder`, { orderedIds }, transport()),
    isStaffResourceList,
  )
}

const SEED_FAILED = 'The starter stories could not be added. Try again.'

function isFillerSeedResult(value: unknown): value is FillerSeedResult {
  if (typeof value !== 'object' || value === null) return false
  const row = value as Record<string, unknown>
  return ['created', 'skipped', 'published', 'scheduled'].every(key => {
    const count = row[key]
    return typeof count === 'number' && Number.isInteger(count) && count >= 0
  })
}

/**
 * Seeds the starter stories; safe to repeat. A rejection's message is what staff should read:
 * the server's `detail` for a 409 (no news outlet), the usual words for an ended session (401) or
 * a refused role (403), otherwise a generic retry message.
 */
export async function seedStarterStories(): Promise<FillerSeedResult> {
  try {
    return await call(
      () => api.post<unknown>('/portal/filler/seed', undefined, transport()),
      isFillerSeedResult,
    )
  } catch (error) {
    const refused = toError(error)
    const { kind, detail } = refused
    if (kind === 'unauthorized' || kind === 'forbidden') throw refused
    const message = kind === 'conflict' ? detail : undefined
    throw new PortalSetupError(kind, message ?? SEED_FAILED, detail)
  }
}

interface ChannelFlags {
  readonly channels: readonly { readonly id: string; readonly enabled: boolean }[]
}

function isChannelFlags(value: unknown): value is ChannelFlags {
  if (typeof value !== 'object' || value === null) return false
  const { channels } = value as { channels?: unknown }
  return Array.isArray(channels) && channels.every((channel: unknown) => {
    if (typeof channel !== 'object' || channel === null) return false
    const c = channel as { id?: unknown; enabled?: unknown }
    return typeof c.id === 'string' && typeof c.enabled === 'boolean'
  })
}

/** The ids of the channels switched on for this exercise. */
export async function getEnabledChannelIds(): Promise<readonly string[]> {
  const body = await call(() => api.get<unknown>('/channel-nav-config', transport()), isChannelFlags)
  return body.channels.filter(channel => channel.enabled).map(channel => channel.id)
}

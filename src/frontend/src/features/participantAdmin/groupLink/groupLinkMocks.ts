/**
 * features/participantAdmin/groupLink/groupLinkMocks.ts
 * ---------------------------------------------------------------------------
 * The in-memory `/staff/group-link` for mock data (easy-login 15), attached by
 * `groupLinkService.ts` at its one flip point. The address it hands out starts `demo-`, so
 * the mock guest page (`features/login/services/guestJoinService.ts`) accepts it.
 * `groupLinkMockControls` is for tests only. World: STAFF.
 */

import { AxiosError, type AxiosAdapter } from 'axios'
import type { GroupLinkDto, GroupLinkStatusDto, GroupLinkUpdate } from './types'

const DAY_MS = 86_400_000

/** A stand-in for the server's QR code, so the layout can be seen on mock data. */
const MOCK_QR = `data:image/svg+xml;base64,${btoa(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 7 7"><path d="M0 0h7v7H0z" fill="#fff"/>'
  + '<path d="M1 1h2v2H1zM4 1h2v2H4zM1 4h2v2H1zM4 4h1v1H4zM5 5h1v1H5z"/></svg>',
)}`

let link: GroupLinkDto | undefined
let generation = 0
let overrides: Partial<GroupLinkStatusDto> = {}
let failure: { status: number; detail?: string } | null = null

function fresh(joinedCount: number, maxGuests: number): GroupLinkDto {
  generation += 1
  return {
    state: 'open',
    joinUrl: `${window.location.origin}/join/guest/demo-group-link-${generation}`,
    qrSvgDataUri: MOCK_QR,
    joinedCount,
    maxGuests,
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 30 * DAY_MS).toISOString(),
  }
}

export const groupLinkMockAdapter: AxiosAdapter = config => {
  const answer = (status: number, data: unknown) => {
    const response = { data, status, statusText: '', headers: {}, config }
    return status < 400
      ? Promise.resolve(response)
      : Promise.reject(new AxiosError(`HTTP ${status}`, 'ERR_BAD_REQUEST', config, undefined, response))
  }

  if (failure !== null) {
    const { status, detail } = failure
    failure = null
    return answer(status, { detail })
  }
  if (config.method === 'post' && config.url?.endsWith('/replace')) {
    if (link === undefined) return answer(404, '')
    link = fresh(link.joinedCount, link.maxGuests)
  } else if (config.method === 'post') {
    link ??= fresh(0, 60)
  } else if (config.method === 'put') {
    if (link === undefined) return answer(404, '')
    const update = JSON.parse(String(config.data)) as GroupLinkUpdate
    link = {
      ...link,
      ...(update.maxGuests !== undefined ? { maxGuests: update.maxGuests } : {}),
      ...(update.open !== undefined ? { state: update.open ? 'open' : 'closed' } : {}),
    }
  }
  return answer(200, { enabled: true, joinLinksAvailable: true, link, ...overrides })
}

export const groupLinkMockControls = {
  reset(): void {
    link = undefined
    generation = 0
    overrides = {}
    failure = null
  },
  setLink(changes: Partial<GroupLinkDto>): void {
    link = { ...(link ?? fresh(0, 60)), ...changes }
  },
  setStatus(changes: Partial<GroupLinkStatusDto>): void {
    overrides = changes
  },
  failNext(status: number, detail?: string): void {
    failure = { status, detail }
  },
}

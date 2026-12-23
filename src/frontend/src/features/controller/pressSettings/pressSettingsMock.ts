/**
 * features/controller/pressSettings/pressSettingsMock.ts
 * ---------------------------------------------------------------------------
 * A small in-memory stand-in for story 06's `GET|PUT /api/press/settings`: off by default,
 * versioned (a stale PUT is a 409 carrying the current settings in `item`), full replace, the same
 * approver 400s, and a save that stops requiring approval for an org closes its open requests. The
 * org list is the first four seeded org personas, the ones `contentMock` gives a press newsroom.
 */

import axios, { type AxiosAdapter, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { SEEDED_PERSONAS } from '@/features/personas'
import type {
  PressApprovalOrgWrite,
  PressApprovalSettings,
  PressApprovalSettingsWrite,
  PressApproverRoute,
} from './pressSettingsTypes'

interface MockOrg {
  readonly id: string
  readonly name: string
  readonly pendingCount?: number
  readonly scheduledCount?: number
}

const seededOrgs = (): MockOrg[] => SEEDED_PERSONAS
  .filter(persona => persona.kind === 'org')
  .slice(0, 4)
  .map(persona => ({ id: persona.id, name: persona.displayName }))

interface Stored {
  enabled: boolean
  defaultApprover: PressApproverRoute | null
  allowSelfApproval: boolean
  overrides: readonly PressApprovalOrgWrite[]
  version: number
  updatedAt: string | null
}

const initial = (): Stored => ({
  enabled: false,
  defaultApprover: null,
  allowSelfApproval: false,
  overrides: [],
  version: 0,
  updatedAt: null,
})

let stored = initial()
let orgs = seededOrgs()

let held: string | null = null

/** Test control: that method never answers, and ends only by the request's own timeout. */
export function holdMockPressRequests(method: 'get' | 'put' | null): void {
  held = method
}

function hang(config: InternalAxiosRequestConfig): Promise<AxiosResponse> {
  return new Promise((_resolve, reject) => {
    if (!config.timeout) return
    setTimeout(
      () => reject(new axios.AxiosError('timeout', 'ECONNABORTED', config)),
      config.timeout,
    )
  })
}

export function resetPressSettingsMock(): void {
  held = null
  stored = initial()
  orgs = seededOrgs()
}

/** Test control: which orgs have a press newsroom. */
export function setMockPressOrgs(next: readonly MockOrg[]): void {
  orgs = [...next]
}

function project(): PressApprovalSettings {
  return {
    enabled: stored.enabled,
    defaultApprover: stored.defaultApprover,
    allowSelfApproval: stored.allowSelfApproval,
    version: stored.version,
    updatedAt: stored.updatedAt,
    orgs: orgs.map(org => {
      const over = stored.overrides.find(entry => entry.orgPersonaId === org.id)
      return {
        orgPersonaId: org.id,
        name: org.name,
        required: over?.required ?? null,
        approver: over?.approver ?? null,
        effectiveRequired: over?.required ?? stored.enabled,
        effectiveApprover: over?.approver ?? stored.defaultApprover,
        pendingCount: org.pendingCount ?? 0,
        scheduledCount: org.scheduledCount ?? 0,
      }
    }),
  }
}

/** A write as another controller would make it: replaces the settings and bumps the version. */
export function writeMockPressSettings(
  write: Omit<PressApprovalSettingsWrite, 'version'>,
): PressApprovalSettings {
  stored = {
    enabled: write.enabled,
    defaultApprover: write.defaultApprover,
    allowSelfApproval: write.allowSelfApproval,
    overrides: write.orgs,
    version: stored.version + 1,
    updatedAt: new Date().toISOString(),
  }
  orgs = orgs.map(org => {
    const over = write.orgs.find(entry => entry.orgPersonaId === org.id)
    return (over?.required ?? write.enabled) ? org : { ...org, pendingCount: 0 }
  })
  return project()
}

/** Story 06's approver rules, as its 400 message; null when the write is fine. */
function approverRefusal(write: PressApprovalSettingsWrite): string | null {
  if (write.defaultApprover !== null) return null
  if (write.enabled) {
    return 'Turning approval on needs a default approver, so every release that waits has someone '
      + 'who can approve it.'
  }
  return write.orgs.some(entry => entry.required === true && entry.approver === null)
    ? 'Every org that requires approval needs an approver: set a default approver or the org\'s own.'
    : null
}

function respond(
  config: InternalAxiosRequestConfig,
  status: number,
  data: unknown,
): Promise<AxiosResponse> {
  const response: AxiosResponse = {
    data: structuredClone(data), status, statusText: String(status), headers: {}, config,
  }
  return status < 300
    ? Promise.resolve(response)
    : Promise.reject(
      new axios.AxiosError(`HTTP ${status}`, undefined, config, undefined, response),
    )
}

export const pressSettingsMockAdapter: AxiosAdapter = config => {
  if (config.method === held) return hang(config)
  if (config.method !== 'put') return respond(config, 200, project())
  const write = JSON.parse(String(config.data)) as PressApprovalSettingsWrite
  const refusal = approverRefusal(write)
  if (refusal) return respond(config, 400, { detail: refusal })
  if (write.version !== stored.version) {
    return respond(config, 409, {
      detail: 'The approval settings were changed by someone else. Reload them and try again.',
      item: project(),
    })
  }
  return respond(config, 200, writeMockPressSettings(write))
}

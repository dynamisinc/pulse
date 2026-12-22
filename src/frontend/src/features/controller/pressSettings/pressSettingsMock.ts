/**
 * features/controller/pressSettings/pressSettingsMock.ts
 * ---------------------------------------------------------------------------
 * A small in-memory stand-in for story 06's `GET|PUT /api/press/settings`: off by default,
 * versioned (a stale PUT is a 409 carrying the current settings in `item`), full replace, and the
 * same "every org that requires approval needs an approver" 400. The org list is the first four
 * seeded org personas, the ones `contentMock` gives a press newsroom.
 */

import axios, { type AxiosAdapter, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { SEEDED_PERSONAS } from '@/features/personas'
import type {
  PressApprovalOrgWrite,
  PressApprovalSettings,
  PressApprovalSettingsWrite,
  PressApproverRoute,
} from './pressSettingsTypes'

interface MockOrg { readonly id: string; readonly name: string }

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

export function resetPressSettingsMock(): void {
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
  return project()
}

function needsApprover(write: PressApprovalSettingsWrite): boolean {
  if (write.defaultApprover !== null) return false
  const listed = write.orgs.map(entry => entry.orgPersonaId)
  const uncovered = write.enabled
    && (orgs.length === 0 || orgs.some(org => !listed.includes(org.id)))
  return uncovered
    || write.orgs.some(entry => (entry.required ?? write.enabled) && entry.approver === null)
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
  if (config.method !== 'put') return respond(config, 200, project())
  const write = JSON.parse(String(config.data)) as PressApprovalSettingsWrite
  if (needsApprover(write)) {
    return respond(config, 400, {
      detail: 'Every org that requires approval needs an approver: set a default approver or '
        + 'the org\'s own.',
    })
  }
  if (write.version !== stored.version) {
    return respond(config, 409, {
      detail: 'The approval settings were changed by someone else. Reload them and try again.',
      item: project(),
    })
  }
  return respond(config, 200, writeMockPressSettings(write))
}

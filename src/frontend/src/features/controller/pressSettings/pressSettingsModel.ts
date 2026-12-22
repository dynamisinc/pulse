/**
 * features/controller/pressSettings/pressSettingsModel.ts
 * ---------------------------------------------------------------------------
 * The pure rules behind the approval-gate panel: the editable draft, the full-replace body, the
 * effective routing per org (the server's own rule: `required ?? enabled`, own approver else the
 * default), validation, and when a save needs the mid-exercise confirm. No React.
 */

import type { ExerciseStatus } from '@/core/exerciseContext'
import type {
  ApproverRole,
  PressApprovalOrgWrite,
  PressApprovalSettings,
  PressApprovalSettingsWrite,
  PressApproverRoute,
} from './pressSettingsTypes'

export type OrgMode = 'inherit' | 'own' | 'exempt'

export interface OrgDraft {
  readonly orgPersonaId: string
  readonly name: string
  readonly mode: OrgMode
  /** Only meaningful in `own` mode; `null` there means "not chosen yet". */
  readonly approver: PressApproverRoute | null
  /**
   * The stored `required`. This page only writes `null` (follow the switch) or `false` (exempt),
   * but a stored `true` (set through the API) is kept until the controller changes the mode.
   */
  readonly required: boolean | null
}

export interface SettingsDraft {
  readonly enabled: boolean
  readonly defaultApprover: PressApproverRoute | null
  readonly allowSelfApproval: boolean
  readonly orgs: readonly OrgDraft[]
}

export function toDraft(settings: PressApprovalSettings): SettingsDraft {
  return {
    enabled: settings.enabled,
    defaultApprover: settings.defaultApprover ?? null,
    allowSelfApproval: settings.allowSelfApproval,
    orgs: settings.orgs.map(org => ({
      orgPersonaId: org.orgPersonaId,
      name: org.name,
      mode: org.required === false ? 'exempt' : org.approver ? 'own' : 'inherit',
      approver: org.required === false ? null : (org.approver ?? null),
      required: org.required ?? null,
    })),
  }
}

export function withMode(org: OrgDraft, mode: OrgMode): OrgDraft {
  return { ...org, mode, approver: null, required: mode === 'exempt' ? false : null }
}

function orgWrite(org: OrgDraft): PressApprovalOrgWrite {
  return {
    orgPersonaId: org.orgPersonaId,
    required: org.required,
    approver: org.mode === 'own' ? org.approver : null,
  }
}

export function toWrite(draft: SettingsDraft, version: number): PressApprovalSettingsWrite {
  return {
    enabled: draft.enabled,
    defaultApprover: draft.defaultApprover,
    allowSelfApproval: draft.allowSelfApproval,
    orgs: draft.orgs.map(orgWrite).filter(org => org.required !== null || org.approver !== null),
    version,
  }
}

export function isDirty(draft: SettingsDraft, base: PressApprovalSettings): boolean {
  const key = (value: SettingsDraft) =>
    JSON.stringify([toWrite(value, 0), value.orgs.map(org => org.mode)])
  return key(draft) !== key(toDraft(base))
}

export function isRequired(org: OrgDraft, enabled: boolean): boolean {
  return org.required ?? enabled
}

export const ROLE_LABELS: Readonly<Record<ApproverRole, string>> = {
  pio: 'PIO role',
  participant: 'Participant role',
}

export type PersonaName = (personaId: string) => string | undefined

export function approverLabel(route: PressApproverRoute, personaName: PersonaName): string {
  if (route.role !== null && route.role !== undefined) return ROLE_LABELS[route.role]
  return `persona ${personaName(route.personaId ?? '') ?? '(not in the cast list)'}`
}

/** The effective routing of one org, as a sentence. */
export function effectiveText(
  org: OrgDraft,
  draft: Pick<SettingsDraft, 'enabled' | 'defaultApprover'>,
  personaName: PersonaName,
): string {
  if (org.mode === 'exempt') return 'Exempt. Releases publish without approval.'
  const own = org.mode === 'own'
  if (!isRequired(org, draft.enabled)) {
    const later = own && org.approver
      ? ` Own approver (${approverLabel(org.approver, personaName)}) applies when it is on.`
      : ''
    return `No approval needed while the exercise gate is off.${later}`
  }
  const route = own ? org.approver : draft.defaultApprover
  if (!route) return 'Approval required, but no approver is set.'
  const source = own ? 'own approver' : 'exercise default'
  return `Approval required. Approver: ${approverLabel(route, personaName)} (${source}).`
}

/** Mirrors the server's 400 rules, in words that name the org. Empty when the draft can save. */
export function validateDraft(draft: SettingsDraft): string[] {
  const errors: string[] = []
  if (draft.enabled && !draft.defaultApprover && draft.orgs.length === 0) {
    errors.push('Choose a default approver.')
  }
  for (const org of draft.orgs) {
    if (org.mode === 'own' && !org.approver) {
      errors.push(`Choose an approver for ${org.name}.`)
    } else if (
      org.mode === 'inherit' && isRequired(org, draft.enabled) && !draft.defaultApprover
    ) {
      errors.push(`Choose a default approver: ${org.name} requires approval.`)
    }
  }
  return errors
}

/** Whether new releases may already be coming in. An unknown status counts as mid-exercise. */
export function isMidExercise(status: ExerciseStatus | undefined): boolean {
  return status === undefined || status === 'live' || status === 'paused' || status === 'active'
}

/** True when saving `draft` would start holding releases that publish freely under `base`. */
export function turnsGateOn(draft: SettingsDraft, base: PressApprovalSettings): boolean {
  if (draft.enabled && !base.enabled) return true
  return draft.orgs.some(org => {
    const before = base.orgs.find(entry => entry.orgPersonaId === org.orgPersonaId)
    return isRequired(org, draft.enabled) && !(before?.effectiveRequired ?? base.enabled)
  })
}

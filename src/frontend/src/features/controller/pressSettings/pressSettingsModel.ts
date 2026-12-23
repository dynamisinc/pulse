/**
 * features/controller/pressSettings/pressSettingsModel.ts
 * ---------------------------------------------------------------------------
 * The pure rules behind the approval-gate panel: the editable draft, the full-replace body, the
 * effective routing per org (the server's own rule: `required ?? enabled`, own approver else the
 * default), validation, and what a save changes for the mid-exercise confirm. No React.
 */

import type { ExerciseStatus } from '@/core/exerciseContext'
import type {
  ApproverRole,
  PressApprovalOrgWrite,
  PressApprovalSettings,
  PressApprovalSettingsWrite,
  PressApproverRoute,
} from './pressSettingsTypes'

/** `always` is a stored `required: true` with no own approver: only the API can set it. */
export type OrgMode = 'inherit' | 'own' | 'exempt' | 'always'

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
      mode: org.required === false
        ? 'exempt'
        : org.approver ? 'own' : org.required === true ? 'always' : 'inherit',
      approver: org.required === false ? null : (org.approver ?? null),
      required: org.required ?? null,
    })),
  }
}

const orgChoice = (org: OrgDraft) => JSON.stringify([org.mode, org.approver, org.required])

/**
 * Takes the server's org list into the form, keeping the user's edits. An edited org that is no
 * longer listed is KEPT, with its base entry: story 06 accepts an override for an org without a
 * newsroom, so the edit can still be saved.
 */
export function mergeOrgs(
  draft: SettingsDraft,
  base: PressApprovalSettings,
  latest: PressApprovalSettings,
): { readonly draft: SettingsDraft, readonly base: PressApprovalSettings } {
  const listed = toDraft(latest).orgs
  const stored = toDraft(base).orgs
  const isListed = (id: string) => listed.some(org => org.orgPersonaId === id)
  const orgs = listed.map(server => {
    const mine = draft.orgs.find(org => org.orgPersonaId === server.orgPersonaId)
    const was = stored.find(org => org.orgPersonaId === server.orgPersonaId)
    const edited = mine && (!was || orgChoice(mine) !== orgChoice(was))
    return edited ? { ...mine, name: server.name } : server
  })
  const retained = draft.orgs.filter(mine => {
    if (isListed(mine.orgPersonaId)) return false
    const was = stored.find(org => org.orgPersonaId === mine.orgPersonaId)
    return !was || orgChoice(mine) !== orgChoice(was)
  })
  const retainedBase = base.orgs.filter(entry =>
    retained.some(org => org.orgPersonaId === entry.orgPersonaId))
  return {
    draft: { ...draft, orgs: [...orgs, ...retained] },
    base: { ...latest, orgs: [...latest.orgs, ...retainedBase] },
  }
}

export function withMode(org: OrgDraft, mode: OrgMode): OrgDraft {
  const required = mode === 'exempt' ? false : mode === 'always' ? true : null
  return { ...org, mode, approver: null, required }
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
  const apiNote = own && org.required === true
    ? ' Always requires approval (set through the API).'
    : ''
  if (!isRequired(org, draft.enabled)) {
    const later = own && org.approver
      ? ` Own approver (${approverLabel(org.approver, personaName)}) applies when it is on.`
      : ''
    return `No approval needed while the exercise gate is off.${later}`
  }
  const route = own ? org.approver : draft.defaultApprover
  if (!route) return 'Approval required, but no approver is set.'
  const source = own ? 'own approver' : 'exercise default'
  return `Approval required. Approver: ${approverLabel(route, personaName)} (${source}).${apiNote}`
}

export const DEFAULT_APPROVER_FIELD = 'press-default-approver'
export const orgApproverField = (orgPersonaId: string) => `press-org-${orgPersonaId}-approver`

/** A validation message and the select (by element id) it belongs to. */
export interface DraftProblem {
  readonly field: string
  readonly message: string
}

/** Mirrors the server's 400 rules. Empty when the draft can save. */
export function validateDraft(draft: SettingsDraft): DraftProblem[] {
  const problems: DraftProblem[] = []
  if (!draft.defaultApprover) {
    const needing = draft.orgs
      .filter(org => org.mode !== 'own' && org.required === true)
      .map(org => org.name)
    if (draft.enabled) {
      problems.push({
        field: DEFAULT_APPROVER_FIELD,
        message: 'Choose a default approver: turning approval on needs one.',
      })
    } else if (needing.length > 0) {
      problems.push({
        field: DEFAULT_APPROVER_FIELD,
        message: `Choose a default approver: approval is required for ${needing.join(', ')}.`,
      })
    }
  }
  for (const org of draft.orgs) {
    if (org.mode === 'own' && !org.approver) {
      problems.push({
        field: orgApproverField(org.orgPersonaId),
        message: `Choose an approver for ${org.name}.`,
      })
    }
  }
  return problems
}

/** Whether new releases may already be coming in. An unknown status counts as mid-exercise. */
export function isMidExercise(status: ExerciseStatus | undefined): boolean {
  return status === undefined || status === 'live' || status === 'paused' || status === 'active'
}

export interface OrgImpact {
  readonly name: string
  readonly count: number
}

/** What saving `draft` over `base` changes for releases already in flight. */
export interface GateChange {
  /** Approval starts being required (for the exercise, or for at least one org). */
  readonly tightens: boolean
  /** Approval stops being required for at least one org, or the exercise switch goes off. */
  readonly loosens: boolean
  /** Newly held orgs with participant-scheduled releases that have no approval. */
  readonly held: readonly OrgImpact[]
  /** Released orgs with open approval requests, which the save closes. */
  readonly closed: readonly OrgImpact[]
  /** Released orgs with scheduled releases that will now publish without approval. */
  readonly freed: readonly OrgImpact[]
}

/** `latest` supplies the counts: the freshest read, which may be newer than `base`. */
export function gateChange(
  draft: SettingsDraft,
  base: PressApprovalSettings,
  latest: PressApprovalSettings,
): GateChange {
  let tightens = draft.enabled && !base.enabled
  let loosens = !draft.enabled && base.enabled
  const held: OrgImpact[] = []
  const closed: OrgImpact[] = []
  const freed: OrgImpact[] = []
  for (const org of draft.orgs) {
    const before = base.orgs.find(entry => entry.orgPersonaId === org.orgPersonaId)
    const was = before?.effectiveRequired ?? base.enabled
    const will = isRequired(org, draft.enabled)
    if (was === will) continue
    const counts = latest.orgs.find(entry => entry.orgPersonaId === org.orgPersonaId)
    const { name } = org
    if (will) {
      tightens = true
      if (counts?.scheduledCount) held.push({ name, count: counts.scheduledCount })
    } else {
      loosens = true
      if (counts?.pendingCount) closed.push({ name, count: counts.pendingCount })
      if (counts?.scheduledCount) freed.push({ name, count: counts.scheduledCount })
    }
  }
  return { tightens, loosens, held, closed, freed }
}

export function releases(count: number, kind: 'waiting' | 'scheduled'): string {
  const noun = count === 1 ? 'release' : 'releases'
  return kind === 'waiting'
    ? `${count} ${noun} waiting for approval`
    : `${count} scheduled ${noun}`
}

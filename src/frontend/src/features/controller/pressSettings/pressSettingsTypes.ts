/**
 * features/controller/pressSettings/pressSettingsTypes.ts
 * ---------------------------------------------------------------------------
 * The wire shapes of `GET|PUT /api/press/settings`, exactly as press-room story 06 publishes them
 * (`Features/Press/Approval/PressApprovalDtos.cs`), and their shape guard. STAFF data. No exercise
 * id anywhere: the scope is the session's (COR-001).
 */

/** The participant roles story 06 can route approval to (`PressApprovalVocabulary`). */
export const APPROVER_ROLES = ['pio', 'participant'] as const
export type ApproverRole = (typeof APPROVER_ROLES)[number]

/** An approver route: exactly one of `role` or `personaId` is set. */
export interface PressApproverRoute {
  readonly role: ApproverRole | null
  readonly personaId: string | null
}

export interface PressApprovalOrgSetting {
  readonly orgPersonaId: string
  readonly name: string
  /** `null` follows the exercise switch; `true` always requires approval; `false` is exempt. */
  readonly required: boolean | null
  /** `null` follows the default approver. */
  readonly approver: PressApproverRoute | null
  readonly effectiveRequired: boolean
  readonly effectiveApprover: PressApproverRoute | null
  /** Open approval requests. A save that stops requiring approval for the org closes them. */
  readonly pendingCount: number
  /** Participant-scheduled releases, not yet published, with no standing approval. */
  readonly scheduledCount: number
}

export interface PressApprovalSettings {
  readonly enabled: boolean
  readonly defaultApprover: PressApproverRoute | null
  readonly allowSelfApproval: boolean
  readonly orgs: readonly PressApprovalOrgSetting[]
  /** The concurrency token; 0 before the first save. */
  readonly version: number
  readonly updatedAt: string | null
}

export interface PressApprovalOrgWrite {
  readonly orgPersonaId: string
  readonly required: boolean | null
  readonly approver: PressApproverRoute | null
}

/** A FULL REPLACE: an org not listed has no override. */
export interface PressApprovalSettingsWrite {
  readonly enabled: boolean
  readonly defaultApprover: PressApproverRoute | null
  readonly allowSelfApproval: boolean
  readonly orgs: readonly PressApprovalOrgWrite[]
  readonly version: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isRoute(value: unknown): value is PressApproverRoute | null {
  if (value === null || value === undefined) return true
  if (!isRecord(value)) return false
  const { role, personaId } = value
  if (typeof role === 'string') return (APPROVER_ROLES as readonly string[]).includes(role)
  return typeof personaId === 'string'
}

function isOrg(value: unknown): boolean {
  return isRecord(value)
    && typeof value.orgPersonaId === 'string'
    && typeof value.name === 'string'
    && (value.required === null || value.required === undefined || typeof value.required === 'boolean')
    && typeof value.effectiveRequired === 'boolean'
    && typeof value.pendingCount === 'number'
    && typeof value.scheduledCount === 'number'
    && isRoute(value.approver)
    && isRoute(value.effectiveApprover)
}

export function isPressApprovalSettings(value: unknown): value is PressApprovalSettings {
  return isRecord(value)
    && typeof value.enabled === 'boolean'
    && typeof value.allowSelfApproval === 'boolean'
    && typeof value.version === 'number'
    && isRoute(value.defaultApprover)
    && Array.isArray(value.orgs)
    && value.orgs.every(isOrg)
}

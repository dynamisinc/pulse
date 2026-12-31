/**
 * features/orgDirectory/types.ts
 * ---------------------------------------------------------------------------
 * Wire/domain types for the org people directory (identity-auth-roles story 19, #574).
 * Mirrors `Pulse.WebApi/Features/Org/PeopleDirectory/OrgPeopleDtos.cs` verbatim.
 * STAFF world. Instants are SERVER WALL-CLOCK admin metadata (COR-053 binds only participant UI).
 */

/** One live enrollment line of a person (exercise name + role, lead marker). */
export interface OrgPersonEnrollment {
  readonly exerciseId: string
  readonly exerciseName: string
  readonly role: string
  readonly isLead: boolean
}

/** One person of the caller's organization. Carries no credential material. */
export interface OrgPerson {
  readonly id: string
  readonly displayName: string
  readonly email: string | null
  readonly orgRole: 'orgAdmin' | null
  readonly disabled: boolean
  readonly disabledAt: string | null
  /** Non-null only while a lockout is active NOW. */
  readonly lockedOutUntil: string | null
  /** Whether a Pulse password is set (a yes/no, never the hash; #848 / #849). */
  readonly hasPassword: boolean
  /** Signed in with a work account and holds no role yet: an admin has to act. */
  readonly waitingForAccess: boolean
  /** No way to sign in yet: no password, work account or outside sign-in (#1131). */
  readonly invited?: boolean
  readonly enrollments: readonly OrgPersonEnrollment[]
}

/** One page of the directory. */
export interface OrgPeoplePage {
  readonly items: readonly OrgPerson[]
  readonly page: number
  readonly pageSize: number
  readonly total: number
}

/** Query for the list. `search` is trimmed by the caller; the server bounds it to 200 chars. */
export interface OrgPeopleQuery {
  readonly search: string
  readonly page: number
  readonly pageSize: number
}

/** PATCH body: exactly one member. */
export type OrgPersonPatch =
  | { readonly isOrgAdmin: boolean }
  | { readonly disabled: boolean }
  | { readonly displayName: string }
  | { readonly email: string }

/** POST /org/people/invite body. */
export interface OrgInviteRequest {
  readonly email: string
  readonly displayName: string
}

/** POST /org/people/{id}/invite body (#849): invite an existing person, setting their email. */
export interface OrgInviteExistingRequest {
  readonly personId: string
  readonly email: string
}

/**
 * POST /org/people/{id}/password-reset (#895 W-001). With no mailer the link comes back once
 * (`emailed: false`); once a mailer is configured it is emailed to the person only and
 * `resetUrl` is `null` (`emailed` says whether the provider accepted it).
 */
export interface PasswordResetResult {
  readonly resetUrl: string | null
  readonly emailed: boolean
}

/** 200 body of the invite: `inviteUrl` is a single-use bearer link returned ONCE; never log it. */
export interface OrgInviteResult {
  readonly personId: string
  /**
   * Always set by `POST /org/people/invite`. `POST /org/people/{id}/invite` returns `null` once a
   * mailer is configured: the link then goes to the person's address by email only (CR-001, #862).
   */
  readonly inviteUrl: string | null
  readonly emailed: boolean
  /** False = an existing directory person without a password was re-invited (old link voided). */
  readonly created: boolean
}

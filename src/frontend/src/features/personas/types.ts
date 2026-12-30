/**
 * features/personas/types.ts
 * ---------------------------------------------------------------------------
 * The persona data model (feature: persona-management, stories 01 "Persona
 * templates" + 02 "Casts & seeding"; COR-020, COR-021, SOC-054). Staff world:
 * `PersonaTemplate` is org-library authoring data (planners create/edit/clone/
 * archive these, story 01); `Persona` is the exercise-scoped INSTANCE story 02
 * seeding produces from a template. Do not conflate the two shapes — a
 * template is reusable across exercises, an instance belongs to exactly one.
 *
 * This module is the CONTRACT other Social E2 stories build against (notably
 * `posts/02-post-rendering-identity.md` and `posts/03-post-provenance.md`,
 * which import `Persona` to render/attribute a post's author). The field
 * shapes here are locked; do not add/rename fields without checking those
 * consumers.
 *
 * FOLLOW-GRAPH COUNT FIELDS (profiles-social-graph/02 + backend story 07,
 * SOC-051/SOC-054): `followerCount` is the DISPLAYED count (magnitude + real
 * inbound follow edges); `followingCount` is the real outbound-edge count;
 * `audienceMagnitude` is the raw SOC-054 simulated-crowd number
 * `followerCount` is composed from. All three now ride the wire
 * (`GET /api/personas`) on BOTH world shapes — they carry no archetype tell,
 * unlike `personaType`.
 *
 * `followingCount`/`audienceMagnitude` are declared OPTIONAL here for ONE
 * reason ONLY — avoiding a churn edit to the ~15 files (several owned by
 * parallel builders: `PersonaPicker`, `PersonaContextPanel`,
 * `PersonaComposer`, and their tests) that construct `Persona`/`StaffPersona`
 * object literals and would otherwise need updating the moment these fields
 * became required. It is NOT because either value is ever genuinely absent
 * in practice: the live backend (story 07) always returns both, and the
 * Wave-1 mock cast (`seedCast.ts`) populates both on every seeded instance
 * too (see that module's "MOCK/LIVE PARITY" note) — `followerCount ===
 * audienceMagnitude` and `followingCount === 0` for a freshly seeded
 * instance is an asserted invariant (`seedCast.test.ts`). **Promote both to
 * required once the parallel literal-construction sites have caught up** —
 * until then, do not write a defensive "what if this is undefined" branch
 * expecting it to ever actually trigger from a real read path; it can't.
 *
 * Design decisions consumed downstream (not rendered here — this module is
 * pure data/logic, no UI, no COBRA):
 * - R-004 (avatar treatment): `kind` distinguishes human (duotone silhouette)
 *   from org (monogram) accounts; `avatarColor` + `initials` are the raw
 *   inputs either rendering consumes.
 * - R-001 (verified seal): `verified` drives the fixed seal-blue `#2D9CDB`
 *   mark — never themed by the exercise accent (SOC-052, COR-030).
 * - SOC-052 (impersonation training): lookalike unverified accounts must be
 *   visually possible, so `verified` is a plain per-template/per-instance
 *   flag, never inferred from `personaType` or `kind` alone.
 *
 * Instance ids are STABLE and DETERMINISTIC (`personaIdForHandle`) precisely
 * so sibling stories (e.g. posts/03 authoring fixture posts) can reference an
 * author id without importing this feature's seeded fixture array.
 *
 * TWO INSTANCE SHAPES, DELIBERATELY SEPARATE (SOC-052 / D1-008; mirrors the
 * XC-002 `Post` / `ParticipantPostView` split in
 * `@/features/social/types/post.ts`):
 *
 *   - `Persona` — the ONLY shape a participant surface may ever receive. It
 *     has NO `personaType` field: not hidden, not optional, structurally
 *     ABSENT, so a participant surface cannot even compile a read of
 *     `persona.personaType`. This is the whole point — `personaType` is a
 *     machine-readable tell that would identify the `bad-actor` impersonator
 *     without reference to the verified seal, and SOC-052/D1-008 require that
 *     ABSENCE OF THE VERIFIED MARK be the only signal a participant gets.
 *
 *   - `StaffPersona` — the participant shape WIDENED by exactly that one
 *     field, for the staff world (persona picker/type filter, the composer's
 *     "POSTING AS {category}" chip). Mirrors the backend's
 *     `PersonaResponseDto` / `StaffPersonaResponseDto` split: `GET
 *     /api/personas` projects the staff DTO only for a live staff-kind
 *     session, and the participant DTO for everyone else (anonymous /
 *     participant / read-only / expired).
 *
 * `personaType` is deliberately NOT optional on either shape. An optional
 * field would weaken staff typing and let a missing value fail SILENTLY at
 * runtime (an unlabeled category chip, a type filter that matches nothing)
 * instead of loudly at compile time / at the read seam. See
 * `personaService.resolveStaffPersonas` for the runtime half of that guard.
 */

/** The seven persona archetypes (COR-020). Drives default styling, the
 * verification default (`verificationDefaultFor`), and — later — the E8
 * engine's behavior profile.
 *
 * Declared as a `const` tuple so the union and the runtime vocabulary
 * (`isPersonaType`, used by the staff read seam's validator) can never drift
 * apart — an 8th archetype is added in exactly one place. */
export const PERSONA_TYPES = [
  'news-outlet',
  'agency',
  'weather-scientific',
  'citizen',
  'influencer',
  'business',
  'bad-actor',
] as const

export type PersonaType = typeof PERSONA_TYPES[number]

/**
 * Runtime membership test for the `PersonaType` vocabulary. Used by the STAFF
 * read seam to reject a body whose `personaType` is missing or out of
 * vocabulary, rather than let an `undefined` flow into the console's type
 * filter / category chip (where it would silently mis-render).
 */
export function isPersonaType(value: unknown): value is PersonaType {
  return typeof value === 'string' && (PERSONA_TYPES as readonly string[]).includes(value)
}

/** Human (individual) vs org/institutional account. Governs the R-004 avatar
 * treatment (duotone silhouette vs monogram) — never inferred from
 * `personaType`, since a `bad-actor` impersonating an org is still `'org'`. */
export type PersonaKind = 'human' | 'org'

/** Audience magnitude band (SOC-054) — the only follower-count vocabulary;
 * never a raw exact number authored by a planner. Seeding (`seedCast`) derives
 * a concrete `followerCount` from this band. */
export type AudienceBand = 'nano' | 'micro' | 'mid' | 'large' | 'mega'

/**
 * An org-library persona template. Reusable across exercises (NOT
 * exercise-scoped) — story 01. `voiceNotes` is Phase-1-critical (COR-020):
 * the Phase-2 E8 engine's believability depends entirely on the quality of
 * this field, so it is required and must never be an empty string.
 */
export interface PersonaTemplate {
  readonly id: string
  readonly displayName: string
  /** Stored WITHOUT a leading '@' (rendering adds it). */
  readonly handle: string
  readonly kind: PersonaKind
  readonly personaType: PersonaType
  readonly verified: boolean
  readonly avatarColor: string
  readonly initials: string
  readonly bio?: string
  readonly audienceBand: AudienceBand
  /** First-class, Phase-1-critical voice/personality notes (COR-020). Never empty. */
  readonly voiceNotes: string
  readonly backstory?: string
}

/**
 * A template's avatar as the staff API serves it (persona-management story 05, #57): either a pick
 * from the bundled library (`libraryId` = `{personaType}/{slug}`) or an organization-level upload
 * (`mediaId` of the organization media asset). `url` is the read URL, used as an `<img src>` only.
 */
export interface TemplateAvatar {
  readonly source: 'library' | 'upload'
  readonly libraryId?: string
  readonly mediaId?: string
  /** Absent when the server could not produce one (outage degrade): the preview falls back. */
  readonly url?: string
}

/**
 * An org-library persona template as the STAFF API serves it (persona-templates story, #53;
 * `GET /api/staff/persona-templates`). Distinct from the seed `PersonaTemplate` above (the mock
 * cast's fixture, which carries derived styling): this is the editable library row. Org-scoped,
 * never exercise-scoped; staff-only (voice notes and backstory never reach a participant DTO).
 *
 * `kind` is derived by the server from `personaType`. A template may carry an avatar (#57): a
 * bundled-library pick or an organization-level upload (`avatar`); without one it renders initials.
 */
export interface PersonaLibraryTemplate {
  readonly id: string
  readonly displayName: string
  /** Without a leading '@'. Unique per organization, case-insensitive. */
  readonly handle: string
  readonly kind: PersonaKind
  readonly personaType: PersonaType
  readonly verified: boolean
  readonly audienceBand: AudienceBand
  readonly bio?: string
  /** Required, non-blank, <= 4000 (COR-020). */
  readonly voiceNotes: string
  readonly backstory?: string
  /** The template's avatar (story 05, #57); absent when it has none (`null` on the wire). */
  readonly avatar?: TemplateAvatar
  /** True when archived (soft, restorable). Derived from `archived` / `archivedAt` on the wire. */
  readonly archived: boolean
  readonly createdAt?: string
  readonly updatedAt?: string
}

/**
 * An exercise-scoped persona INSTANCE, produced by `seedCast` (story 02,
 * COR-021), in the PARTICIPANT projection. Carries believable derived state
 * (`followerCount`, `joinedAt`) that a template does not and cannot have,
 * since it depends on which exercise + cast it was seeded into.
 *
 * Deliberately has NO `personaType` field — that key does not exist on this
 * type at all (SOC-052/D1-008; see the module header). A participant may only
 * ever infer an account's trustworthiness from the presence/absence of the
 * verified mark, never from a machine-readable archetype label.
 * `personaService.toParticipantPersona` is the sole sanctioned way to narrow a
 * `StaffPersona` down to this shape.
 */
export interface Persona {
  readonly id: string
  readonly exerciseId: string
  readonly templateId: string
  readonly displayName: string
  readonly handle: string
  readonly kind: PersonaKind
  readonly verified: boolean
  readonly avatarColor: string
  readonly initials: string
  readonly bio?: string
  /**
   * Profile image + header banner (contract v2, demo-polish §1.5.6; COR-024).
   * Read URLs the server mints for the persona's `AvatarMediaId`/`BannerMediaId`;
   * ABSENT when the persona has none — the monogram/silhouette (R-004) is then
   * the avatar fallback and the banner is a plain brand-tinted block. Treated as
   * opaque strings; never built client-side. Participant-safe (no archetype tell).
   */
  readonly avatarUrl?: string
  readonly bannerUrl?: string
  /** Free-text profile location (<= 100 chars, sanitized server-side). Absent when unset. */
  readonly location?: string
  readonly audienceBand: AudienceBand
  /** Derived from `audienceBand` at seed time (COR-021, SOC-054) — never authored directly.
   * This is the DISPLAYED count (magnitude + real inbound follow edges, backend story 07). */
  readonly followerCount: number
  /**
   * The real outbound follow-edge count (profiles-social-graph/02+07,
   * SOC-051) — how many accounts THIS persona follows. Optional: see the
   * module header's "FOLLOW-GRAPH COUNT FIELDS" note. Absence means "not yet
   * known", never zero.
   */
  readonly followingCount?: number
  /**
   * The raw SOC-054 audience-magnitude number `followerCount` is composed
   * from (profiles-social-graph/05's `audienceReach()`/`FollowerList` consume
   * this once story 05 wires it live). Optional: see the module header's
   * "FOLLOW-GRAPH COUNT FIELDS" note. Absence means "not yet known", never
   * zero.
   */
  readonly audienceMagnitude?: number
  /** Scenario ISO instant PREDATING the exercise (rendered later via COR-053; never wall-clock). */
  readonly joinedAt: string
}

/**
 * The STAFF projection of a persona instance: `Persona` widened by exactly
 * one field, `personaType`. Served only to a live staff-kind session (the
 * backend's `StaffPersonaResponseDto`); resolved only through
 * `personaService.resolveStaffPersonas()` / `useStaffPersonas()`.
 *
 * Because it EXTENDS `Persona`, a `StaffPersona` is freely usable anywhere a
 * `Persona` is expected — a staff component that reads only the common fields
 * (name/handle/avatar/verified) should keep declaring `Persona` and say so;
 * only components that actually read the archetype take `StaffPersona`.
 *
 * NEVER hand one of these to a participant surface as-is — narrow it through
 * `toParticipantPersona` first.
 */
export interface StaffPersona extends Persona {
  /** The archetype (COR-020). STAFF-ONLY (SOC-052/D1-008) — never participant-visible. */
  readonly personaType: PersonaType
  /**
   * Story 33 (DF-49): the verified persona this UNVERIFIED persona imitates (a controller
   * names it in the persona editor), or null for none. STAFF-ONLY: a participant never
   * learns which account is a lookalike of which (XC-002), so `toParticipantPersona` drops it.
   * OPTIONAL: the server may omit a null member, and absent reads as null.
   */
  readonly imitatesPersonaId?: string | null
  /**
   * Persona-create story (#55): true when a staff member created this persona (the server's
   * `CreatedByStaffUserId` is set). Only such a persona may have its handle edited, and only
   * until first use. Absent/false for the seeded cast. Staff-only: never on a participant DTO.
   */
  readonly createdByStaff?: boolean
  /**
   * Persona-templates story (#53): this persona's OWN copy of the voice/personality notes
   * (COR-020), copied from its template at create time and editable afterwards. The console's
   * PERSONA CONTEXT panel and the engine read this first. Optional and parsed tolerantly: absent
   * for a persona that has none (the seeded cast falls back to the template lookup). STAFF-ONLY
   * (never on a participant DTO).
   */
  readonly voiceNotes?: string
  /** Optional backstory (<= 4000), same copy-then-edit rule as `voiceNotes`. STAFF-ONLY. */
  readonly backstory?: string
  /**
   * Persona-templates story (#53): true when a staff member archived this persona (soft, XC-010,
   * restorable). The staff list omits archived personas unless asked (`?includeArchived=true`);
   * the participant projection never changes (an archived persona's posts and profile still
   * render). Absent reads as false.
   */
  readonly archived?: boolean
  /**
   * Engine cast toggle (#971): true when the AI engine may post as this persona (ambient chatter
   * and storyline bursts). OPTIONAL: an older backend omits it, and the console then hides the
   * "Include in AI cast" switch. STAFF-ONLY (XC-002): never on a participant DTO, so
   * `toParticipantPersona` drops it.
   */
  readonly castable?: boolean
  /**
   * True when a participant plays this persona (#1102). Staff lists keep such accounts apart from
   * the simulated cast and mark them in words. Absent (an older backend) reads as false.
   * STAFF-ONLY (XC-002): never on a participant DTO, so `toParticipantPersona` drops it.
   */
  readonly heldByParticipant?: boolean
}

/**
 * Persona types whose templates default `verified` to `true` (news outlets,
 * agencies, and weather/scientific bodies are institutionally-verifiable
 * voices). Every other type defaults to `false`. This is a DEFAULT, not a
 * rule: a template may still override it explicitly — SOC-052 requires that
 * an unverified lookalike of a verified-by-default type (e.g. a fake agency
 * account) remain visually possible, so nothing here forbids that override.
 */
const VERIFIED_BY_DEFAULT_PERSONA_TYPES: ReadonlySet<PersonaType> = new Set([
  'news-outlet',
  'agency',
  'weather-scientific',
])

/**
 * The type-driven default for a template's `verified` flag (COR-020's
 * "persona type drives... verification defaults" AC). Overridable per
 * template — this function only supplies the default, it does not enforce it.
 */
export function verificationDefaultFor(personaType: PersonaType): boolean {
  return VERIFIED_BY_DEFAULT_PERSONA_TYPES.has(personaType)
}

/**
 * The stable, deterministic id for a persona INSTANCE seeded from the
 * template with this `handle`: `persona-<handle-lowercased>`. Deterministic
 * so other features (e.g. posts/03's author attribution) can reference an
 * author id without importing this feature's seeded fixture array.
 */
export function personaIdForHandle(handle: string): string {
  return `persona-${handle.toLowerCase()}`
}

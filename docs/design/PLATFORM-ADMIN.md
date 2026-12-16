# PLATFORM-ADMIN — the Dynamis platform scope above organizations

**Status:** **DRAFT for Tier-2 sign-off (Tom)**. Nothing here is built. · **Date:** 2026-12-16 · **Issue:** #896
**Amends:** [`ADMIN-IDENTITY-MODEL.md`](ADMIN-IDENTITY-MODEL.md) §1.2 (session kinds), §7 (route families,
provisioning) and §8.2 (role matrix). That doc links here; where the two disagree, this doc wins for the
platform scope only.
**Decision being implemented:** Tom, 2026-12-15, #896 option 2: a new Dynamis-staff role above organizations,
so organizations are created and managed from a screen instead of the bootstrap-secret ops route. The ops
routes stay as break-glass.
**Stories:** [`docs/features/platform-admin/`](../features/platform-admin/feature.md).
**Open decisions:** §13.

> **How to read this.** §1 says what exists today. §2 to §10 each make a decision and give the reason.
> §11 is the threat model and §12 the review record. §13 lists what Tom still has to decide, each with a
> recommendation. The design is written so that the recommended answer to every §13 item is already
> assumed in the text; a different answer changes only the sections that item names.

---

## 0. The rule in one paragraph

A **platform admin** is a Dynamis employee who administers the *set of customer organizations*: lists them,
creates one with its first org admin, re-issues that first admin's invite, and disables or re-enables an
organization. **The role grants nothing inside an organization.** A platform admin cannot read or change an
organization's people directory (beyond the list of its org admins), its exercises, or anything inside an
exercise, and cannot become an org admin or enroll in an exercise through the platform role. If Dynamis
staff need to help a customer inside their organization, the customer's org admin invites them as an ordinary
`Person` in that organization, with separate credentials and the customer's consent. The platform role is
a separate identity, a separate session kind, a separate host and a separate route family, and every one of
those boundaries fails closed on its own.

---

## 1. Where we start (current code, mapped 2026-12-16)

| Concern | Today | Ref |
|---|---|---|
| Creating an organization | `POST /api/ops/organizations {name, adminEmail, adminDisplayName?}`, pre-auth, gated by `X-Bootstrap-Secret` (constant-time, fail closed, bare 404 on a wrong or unset secret), 10/min per-IP limiter, `no-store`. One transaction: `Organization` + slug, first org-admin `Person` (no password) + `StaffUser` facet, 7-day invite token. | `Features/Ops/Organizations/OpsOrganizationService.cs`, #844 |
| Re-issuing the first admin's invite | `POST /api/ops/organizations/{slug}/admin-invite {adminEmail}`, same gate. Refuses `already-active` (has a password or a non-Pulse subject) and `person-disabled`; bare 404 for an unknown slug or a non-admin email. | #847, #862 |
| Invite link delivery | CR-001: while no mailer is configured the link comes back in the response (copy-link); once one is, it is emailed only. Staff email through ACS is #895. | `CredentialTokenService.cs`, #895 |
| Audit | `OrgAuditEvent` (`IOrganizationScoped`, central org filter). The ops create writes `org.organization.created` and `org.invite.issued` with **no actor**. | `Data/Entities/OrgAuditEvent.cs` |
| Session kinds | `staff`, `participant`, `readonly`. `Session.ExerciseId` null means org scope (org admins). Role is read from the row, never a claim. | `Data/Entities/Session.cs` |
| Tenant resolution | `OrganizationResolutionMiddleware` sets `IOrganizationContext` **only** for a staff principal, from `StaffUser.OrganizationId`. Every other principal leaves it unset, and the org filter then matches zero rows. | `Features/OrganizationResolution/` |
| Org-tier gate | `OrgAdminAuthorizationFilter` over `StaffCallerContext`: requires a live `staff` session and a resolved tenant (else 401), then the role (else 403). | `Features/ExerciseLifecycleAdmin/` |
| Organization state | `Organization` has `Id`, `Name`, `Slug`, `CreatedAt`. **No disabled state.** | `Data/Entities/Organization.cs` |
| Identity providers | `PulsePasswordIdentityProvider` (Person email + hash, default) and the config-allowlist `DynamisIdentityProvider` (break-glass). **No SSO, no OIDC library, no MFA** anywhere. | `Features/Identity/Providers/` |
| Hosting | Split origin on UAT (SWA + App Service). Same-origin is #322; the staff console host `console.<domain>` is #836. Neither has shipped. | #322, #836 |

Nobody at Dynamis has a session in Pulse today. Platform operations are a `curl` with a shared secret, the
actor is not recorded, and the secret holder could also have chosen an admin address they control (CR-001
accepted this).

---

## 2. The platform scope and role

### Decision 2.1 — a third tier above the organization, with its own principal

```
Platform (Dynamis)                          ← NEW: no row; it is the deployment
  └── PlatformAdmin*  (NEW table; NOT IOrganizationOwned, NOT IExerciseScoped)
Organization (customer tenant)              ← unchanged; gains DisabledAt (§6.4)
  └── Person ── OrgRole? ── Enrollment* ── Account?     ← unchanged
        └── Exercise ── (everything IExerciseScoped)    ← unchanged
```

- **`PlatformAdmin` is not a `Person`.** It lives in its own table, belongs to no organization, and has no
  `StaffUser` facet, no `Enrollment`, no `OrgRole` and no password. Columns:
  `Id`, `EntraObjectId` (unique), `EntraTenantId`, `DisplayName`, `Email` (display only; never a lookup key),
  `CreatedAt`, `LastSignInAt?`, `DisabledAt?`, `DisabledByPlatformAdminId?`, `DisabledReason?`.
- **Why not `Person.OrgRole = "platformAdmin"` in a "Dynamis" organization?** Every guard written since A1
  reasons about `Person` as an org-owned resolution root. A platform admin row inside an org would be found by
  the slugless sign-in (`email` across orgs), would appear in that org's directory, could be enrolled by that
  org's admin, and would make "is this org-owned?" true for the one identity that must not be. A separate
  table makes all of those impossible by construction rather than by a check someone has to remember.
- **Why not a role on `OrgRole`?** `OrgRole` is inside the tenant boundary by definition (§1.1 of the model).
  The platform role is outside it.

### Decision 2.2 — a new session kind, `platform`

| Session kind | Minted from | `ExerciseId` | `PersonId` | `StaffUserId` | `PlatformAdminId` (NEW) | Role | Host binding |
|---|---|---|---|---|---|---|---|
| `participant` | `Account` | host's exercise | set when person-linked | null | null | `Enrollment.Role` | host exercise (as today) |
| `readonly` | view-only code | host's exercise | null | null | null | `participant` | host exercise (as today) |
| `staff` (exercise) | `Person` + staff `Enrollment` | selected exercise | set | set | null | `Enrollment.Role` | none (as today) |
| `staff` (org) | `Person` with `OrgRole` | **null** | set | set | null | `orgAdmin` | none (as today) |
| **`platform`** | **Entra ID token for a live `PlatformAdmin` (§4)** | **null** | **null** | **null** | **set** | **`platformAdmin`** | **the platform host only (§5.2)** |

- `Session.PlatformAdminId` is a new nullable FK. A check constraint enforces the shape: `Kind = 'platform'`
  ⇔ `PlatformAdminId IS NOT NULL`, and a platform row has null `ExerciseId`, `PersonId`, `StaffUserId`,
  `AccountId` and `PersonaId`.
- **`platformAdmin` is not an `ExerciseRole` and not an `OrgRole`.** The frozen `SessionDto` union gains a
  third arm: `{ world: 'platform', scope: 'platform', role: 'platformAdmin' }`. `isSessionRole(scope, role)`
  accepts it only in that combination (§9).
- **No exercise and no org, both structurally.** `IExerciseContext.CurrentExerciseId` stays null, so every
  exercise-scoped guard already fails closed. `OrganizationResolutionMiddleware` resolves a tenant only for a
  `staff` principal, so `IOrganizationContext` stays unset, the central org filter matches zero rows, and
  `StaffCallerContext` returns null, so every `/api/org/*` route 401s. This needs **no change** to existing
  guards; §7 adds tests that prove it.
- **No refresh token.** A platform session is minted with `RefreshTokenHash = null` and a **60-minute
  absolute lifetime**. Renewal is a new exchange with a fresh Entra token, which the SPA gets silently from
  Entra (MSAL) while the Entra session lasts. Entra is therefore re-consulted at least hourly, so removing
  someone's role in Entra takes effect within the hour even if nobody touches Pulse (§3.3).
- **Relation to org scope.** There is none: no route switches a platform session into org or exercise scope,
  `POST /api/staff/active-exercise` refuses a `platform` session (it is not staff-world), and no org-scope
  session can become a platform session. Changing scope means a separate sign-in on a separate host.

### Decision 2.3 — who holds it

Dynamis employees whose job is customer onboarding, offboarding and support administration. The expected
number is small (two to five). The role is **not** for engineers by default; an engineer who needs it for an
incident gets it through the same just-in-time path (§3.2).

---

## 3. Provisioning and revocation

### Decision 3.1 — the grant lives in Entra; Pulse keeps a mirror and a local kill switch

- **Source of truth:** an **Entra app role** `Pulse.PlatformAdmin` on a single-tenant app registration in the
  Dynamis Entra tenant (one registration per environment: UAT, production). Dynamis IT assigns the app role
  to a user or, preferably, to a security group that is itself eligible through Entra **Privileged Identity
  Management** (PIM), so the role is activated for a time-boxed window with a justification (§13, D3).
- **Pulse mirror:** on the first successful exchange (§4.2), Pulse creates the `PlatformAdmin` row keyed on
  the Entra object id (`oid`) and tenant id (`tid`), and updates `DisplayName`, `Email` and `LastSignInAt` on
  each later exchange. Pulse never creates a row from anything but a validated token.
- **Why Entra and not a Pulse table as the source:** Dynamis offboarding already happens in Entra. A leaver
  loses Pulse platform access with the rest of their access, with no Pulse step to forget. MFA, conditional
  access and PIM come with it (§10). Pulse has no MFA today and would otherwise have to build it for the
  highest-privilege role first.

### Decision 3.2 — bootstrap

There is no chicken-and-egg: the first platform admin is whoever Dynamis IT assigns the app role to. The
deployment needs only the Entra configuration (§10.3). Until it is configured, **every platform route is a
bare 404** (fail closed, same as an unset bootstrap secret), and the ops routes keep working.

### Decision 3.3 — revocation, three levels

| Level | Who | Effect | Latency |
|---|---|---|---|
| **Entra** (normal) | Dynamis IT removes the app role, the group membership, or disables the user | the next exchange is refused | ≤ 60 min (the session's absolute lifetime) |
| **Pulse kill switch** | another platform admin (`POST /api/platform/admins/{id}/disable {reason}`), or ops (§8) | sets `PlatformAdmin.DisabledAt` and, **in the same transaction**, revokes every live session of that admin; exchanges are refused while disabled, even with a valid Entra token | immediate |
| **Break-glass** | holder of the bootstrap secret | `POST /api/ops/platform-sessions/revoke-all` revokes every live `platform` session (§8) | immediate |

- A platform admin **cannot disable themselves** through the console (it would be the easiest way to lose the
  last working admin by mistake), and **cannot disable the last enabled platform admin** (409
  `last-platform-admin`). Ops can do both.
- Re-enabling is `POST /api/platform/admins/{id}/enable {reason}` by another platform admin, or ops. It does
  not restore sessions.
- **Granting is never done in Pulse.** There is no "add platform admin" route in the console or in ops. A
  compromised platform session therefore cannot mint more platform admins.

---

## 4. Sign-in

### Decision 4.1 — Entra ID (OIDC, authorization code + PKCE), exchanged for a Pulse session

1. The platform SPA (on the platform host, §5.2) signs the user in to the Dynamis tenant with MSAL
   (`@azure/msal-browser`), authorization code flow with PKCE, requesting an access token for the Pulse
   platform API scope (`api://<pulse-platform-app-id>/platform.access`).
2. The SPA calls **`POST /api/auth/platform/exchange`** with that token as `Authorization: Bearer`.
3. The API validates the token **itself**, with no trust in the SPA:
   - signature against the tenant's OIDC signing keys (metadata cached, refreshed on unknown `kid`);
   - `iss` and `tid` equal the configured Dynamis tenant (no multi-tenant, no `common` endpoint);
   - `aud` equals the configured platform API app id; `exp`/`nbf` with 2 minutes' skew;
   - `roles` contains `Pulse.PlatformAdmin`;
   - **MFA**: the `amr` claim contains `mfa` (or the configured authentication-context `acrs` value is
     present). A token without it is refused, even if conditional access was misconfigured (§10.1);
   - `iat` is within the last 10 minutes (a replayed old token is refused).
4. It upserts the `PlatformAdmin` mirror (§3.1). If the row is disabled → refused.
5. It mints a `platform` session (§2.2) and returns the opaque bearer token in the body, with `no-store`.
   The Entra token is **not stored** and is never used again by the API.

Every refusal returns the same `401 {"error":"platform-sign-in-refused"}` (no oracle for "wrong tenant" vs
"no role" vs "no MFA" vs "disabled"); the reason goes to the platform audit (§8) and the application log.
The route is pre-auth (on `PreAuthAllowlist`), host-bound (§5.2) and behind its own per-IP limiter
(10/min).

**Why exchange rather than accept Entra tokens on every request:** every other Pulse route authorizes from a
`Session` row (revocable, role read from the row, never a claim). Keeping that means the kill switch,
revoke-all, the session sweep and every existing middleware work unchanged.

### Decision 4.2 — the backend dependency

Validation uses `Microsoft.IdentityModel.Protocols.OpenIdConnect` +
`Microsoft.IdentityModel.JsonWebTokens` (the libraries ASP.NET Core's JWT bearer handler is built on), called
from the exchange service. **No authentication scheme is registered**: Pulse's existing session middleware
stays the only scheme, so no other route can accidentally accept an Entra token.

### Decision 4.3 — sign-out

`POST /api/auth/logout` (existing) revokes the platform session. The SPA then also signs out of MSAL's local
cache; it does not sign the user out of Entra globally.

---

## 5. Hosting

### Decision 5.1 — a separate origin: `platform.<platform-domain>`

The platform console is served on its **own host**, set by config `PlatformConsole:Host` (for UAT, for
example, `platform-pulse-uat.cobrasoftware.com`; exact name with #836's). It is **not** a path on the staff
console host.

- **Why a separate origin:** staff tokens live in per-tab `sessionStorage`, per origin. On a separate origin a
  script injected into the org console (say, through a future rich-text bug) cannot read a platform token,
  and the one-world-per-origin rule (§1.2 of the model) is satisfied without a third world on the console
  host. The CSP can be stricter than the console's, because the platform console renders no customer content
  except organization names and admin names.
- **Same-origin with the API (#322).** The platform host is a custom domain on the same Static Web App, with
  the linked `/api` backend that #322 sets up, so the API sees the platform host after the trusted forwarded
  headers (#480/story 18).

### Decision 5.2 — the host is a binding, enforced in two directions

- **`/api/platform/*` and `/api/auth/platform/exchange` answer only on the platform host.** Any other host
  gets the bare 404, before authentication. `PlatformConsole:Host` unset → every platform route is a bare
  404 everywhere.
- **A `platform` session is valid only on the platform host.** `SessionAuthenticationMiddleware` gets a
  fourth branch, alongside the participant host binding: a `platform` session presented on any other host is
  treated as no session (401), so a leaked platform token cannot be replayed against a customer host, even
  though the routes it could reach there refuse it anyway.
- **The platform host serves nothing else.** Host resolution on it resolves no exercise and no organization;
  participant routes, `/api/org/*`, `/api/staff/*` and staff sign-in all fail closed there (404 for routes,
  401 for sign-in), proved by tests. The SPA mounts only the platform route tree on that host.
- **CORS:** the platform origin is allowed only for `/api/platform/*`, `/api/auth/platform/exchange`,
  `/api/auth/logout` and `/api/session`; no wildcard. With #322's same-origin there is no CORS for it at all.
- **Ordering.** The platform **API** stories can land before #322 (they are inert until `PlatformConsole:Host`
  is set). The platform **console** cannot be deployed until #322 is on UAT, because the host binding needs
  the API to see the real host. #836 is not a dependency, but the two hosts are provisioned the same way and
  should be done together (§13, D5).

---

## 6. What a platform admin can see and do

### Decision 6.1 — the capability list (and nothing else)

| # | Capability | Route | Notes |
|---|---|---|---|
| P1 | Who am I | `GET /api/platform/me` | display name, email, session expiry |
| P2 | List organizations | `GET /api/platform/organizations?search=&status=&page=` | name, slug, created, status (`active`/`disabled`), counts (§6.2) |
| P3 | Organization detail | `GET /api/platform/organizations/{slug}` | P2's fields + its org admins (§6.2) + the last 20 platform actions on it |
| P4 | Create organization + first-admin invite | `POST /api/platform/organizations {name, adminEmail, adminDisplayName?}` | the same service as the ops route (§8.1); 201 with `inviteUrl` only while no mailer is configured (CR-001) |
| P5 | Re-issue the first admin's invite | `POST /api/platform/organizations/{slug}/admin-invite {adminEmail}` | exactly #847's rules: only an org admin who has **never activated** (no password, Pulse-local subject), not disabled; otherwise `already-active` / `person-disabled` / bare 404 |
| P6 | Disable an organization | `POST /api/platform/organizations/{slug}/disable {reason, confirmSlug}` | §6.4; step-up (§10.2) |
| P7 | Re-enable an organization | `POST /api/platform/organizations/{slug}/enable {reason}` | §6.4 |
| P8 | Platform admins | `GET /api/platform/admins`, `POST …/{id}/disable {reason}`, `POST …/{id}/enable {reason}` | §3.3; never self, never the last |
| P9 | Platform audit | `GET /api/platform/audit?org=&kind=&actor=&from=&to=` | §8; read-only |

**Invite authority.** A first-admin invite issued from the platform carries `IssuedByPersonId = null`, as the
ops invite does: its authority is the platform, not the individual admin. Disabling the platform admin who
issued it (§3.3) therefore does **not** void it; it still expires after 7 days, and the re-issue (P5) voids
it. Re-enabling an organization (P7) needs no step-up, because it only restores what a reasoned, step-up
disable took away.

Every route is `/api/platform/*`, platform-host-only (§5.2), `platform`-session-only (§7.1), `no-store`, and
rate-limited per session (60/min reads, 10/min writes).

### Decision 6.2 — what the reads disclose

- **Counts, never names, for anything inside an organization.** P2/P3 show: number of people, number of org
  admins, and the number of exercises **by lifecycle state** (`build`, `staged`, `live`, `paused`,
  `completed`, `archived`). Exercise names, hostnames, participant names, personas and content are never
  returned. An internal exercise name can leak a scenario (#376); the count is enough to answer "is this org
  in use?" and "is anything live?" (needed for P6).
- **Org admins only, from the people directory.** P3 lists each `Person` with `OrgRole = orgAdmin`: display
  name, email, status (`invited`, `active`, `disabled`), and last sign-in time. That is what P5 needs and what
  support needs to say "your admin is X". Other people are counted, not listed.
- **No sign-in or session details of customer users** beyond each org admin's last sign-in time.

### Decision 6.3 — what it must never do

Each of these is refused by construction (no route exists) **and** proved by a test (§7.3):

- read anything `IExerciseScoped` (posts, personas, accounts, enrollments, telemetry, media, run sheet,
  engine state), or any exercise's name, hostname or settings;
- act inside an exercise: lifecycle transitions, enrollments, roster, content, engine controls;
- read or change the people directory beyond P3's org-admin list; create, edit, disable, delete or reset any
  `Person`; grant or revoke `OrgRole`;
- **add an org admin to an existing organization** or issue an invite to any address other than the named,
  never-activated first admin (P5). This is the take-over path, and §13 D2 keeps it on break-glass;
- sign in as, impersonate, or mint a session for any customer user;
- change an organization's slug, or delete an organization (§13 D6);
- grant the platform role (§3.3).

**Support access is by invitation.** When a customer asks Dynamis for hands-on help, their org admin invites
the Dynamis person (with a Dynamis email) into their org as an ordinary `Person`, and removes them afterwards.
That access is visible in the customer's own directory and audit, under the customer's control.

### Decision 6.4 — disabling an organization

**New columns:** `Organizations.DisabledAt?`, `DisabledReason?` (≤ 500), `DisabledByPlatformAdminId?`.
`OrgAuditEvent` gets the event too (§8.2).

**Precondition (§13 D4):** refused with `409 {"error":"organization-has-active-exercise","count":n}` while
any of its exercises is `live` or `paused`. The customer's controller ends the exercise first. An emergency
disable of a running exercise is break-glass only (§8.1).

**Effects, in one transaction under an exclusive lock on the `Organization` row:**
1. Stamp `DisabledAt`, reason and actor.
2. Revoke **every live session** minted for the organization: staff and org-scope sessions of its people,
   and participant and read-only sessions on its exercises. Abort their SignalR connections through
   `SessionConnectionRegistry` after commit (the existing revocation path, §1.1 of the model).
3. Write the platform and org audit events.

**While disabled, fail closed everywhere a session can start or continue:**
- **Staff sign-in** (slug, slugless and `choose`): a disabled org is never a candidate. With a slug → the
  uniform 401. Slugless → the org is dropped from the candidates before verification, so the response is
  identical to "no such person there". Its `LoginChoiceCandidate` rows are not honoured.
- **Participant sign-in** (password, personal link, day word, view-only code) on its exercise hosts → the
  uniform 401.
- **Refresh** of any session that somehow survived → refused (the refresh path re-reads the org state).
- **Invite and reset redemption** → the generic "link is not valid" response; the tokens are kept, not
  voided, so an accidental disable does not destroy pending invites (they still expire on schedule).
  **Forgot-password** → 202 and nothing sent.
- **Exercise context** (`GET /api/exercise-context`) for its exercise hosts → the bare 404 any unknown host
  gets. Participants see the generic "not found" page, which reveals nothing about the organization
  (XC-002).
- **Background work**: with no exercise live or paused (the precondition), the reaction loop and engine have
  nothing to run. Scheduled jobs that iterate exercises skip a disabled org.

**Race with sign-in:** session minting takes a shared lock on the `Organization` row (in the same lock order
as `PersonSessionLock`: organization, then person), and disable takes an exclusive one. A sign-in that
started before the disable either commits first (and its session is revoked by step 2) or waits and then
sees `DisabledAt`. A test covers both orderings (the #858 pattern).

**Re-enable:** clears the three columns, audited. Sessions are not restored; people sign in again.

**Data is kept.** Disable is suspension, not deletion. Deletion and data export are out of scope (§13 D6).

---

## 7. Isolation

### Decision 7.1 — the gate: `PlatformAdminAuthorizationFilter`

A sibling of `OrgAdminAuthorizationFilter`, attached to the whole `/api/platform` route group:
1. host is the platform host, else the bare 404 (§5.2);
2. a live session of kind `platform` with a non-null `PlatformAdminId`, else **the bare 404** (not 401/403:
   a customer session must not learn the route family exists);
3. the `PlatformAdmin` row is enabled, **read live on every request** (one indexed read), else 401 and the
   session is revoked. This is what makes the kill switch immediate even for a request in flight.

Services re-check the same facts through a `PlatformCallerContext` (the `StaffCallerContext` pattern), so a
filter missing from one route is not enough to open it.

### Decision 7.2 — the data boundary in code

- **`Features/Platform/*` is the only code that runs under a platform session.** Its reads of other tenants
  use explicit `InOrganization(orgId)` on `Person` and `Exercise`, each marked with a new sweep exemption,
  **`org-scope-exempt(PlatformScope)`**, which `OrganizationScopeSweepTests` counts and allows **only** inside
  `Features/Platform/`.
- **An architecture test forbids `Features/Platform/*` from referencing any `IExerciseScoped` entity type**
  (or its `DbSet`), any `IOrganizationScoped` entity type other than `OrgAuditEvent` (write only), and
  `Persona`, `Account`, `Enrollment`, `Post`, `MediaAsset`, `TelemetryEvent` by name. Exercise counts come
  from a projection of `Exercise.Status` grouped by `OrganizationId` and nothing else.
- **Projection DTOs only.** No platform route returns an entity; every DTO is a record defined in
  `Features/Platform/` with an XC-002-style "fields allowed" test, so a new column on `Person` or `Exercise`
  cannot leak by being serialized.
- **Writes** go through the existing services (provisioning, invite), which take an explicit target
  organization and an actor (§8.1). Disable is a new service in `Features/Platform/`.

### Decision 7.3 — the role matrix gains a column

§8.2 of the model is extended. The test that proves it (`RoleMatrixTests`, route × role) gains a
`platformAdmin` column and the rows below.

| Capability | **platformAdmin** | orgAdmin | planner | controller | evaluator | participant / pio | readonly |
|---|---|---|---|---|---|---|---|
| P1–P9 (`/api/platform/*`) | ✅ | 404 | 404 | 404 | 404 | 404 | 404 |
| `POST /api/auth/platform/exchange` | ✅ (Entra token) | 401 | 401 | 401 | 401 | 401 | 401 |
| Every existing row of §8.2 (org, staff, exercise, participant routes) | **— (401/403/404, as each route's anonymous case)** | as today | as today | as today | as today | as today | as today |
| `GET /api/session`, `POST /api/auth/logout` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `GET /api/staff/assignments`, `POST /api/staff/active-exercise` | — | ✅ | ✅ | ✅ | ✅ | — | — |
| `/api/me/*` | — (no person) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| SignalR hub connect | — (refused) | — | ✅ | ✅ | ✅ | ✅ | ✅ |

Plus explicit isolation tests:
- a `platform` session on every `/api/org/*`, `/api/staff/*`, participant and hub route is refused, on the
  platform host **and** on a customer host;
- a `platform` session on a non-platform host is treated as no session;
- an `orgAdmin` session (and every other kind) on every `/api/platform/*` route gets the bare 404;
- a `Person` whose email equals a platform admin's email gets nothing from the platform family (the grant is
  the Entra `oid`, never an email);
- P3 for org A never returns a row of org B (foreign-org case per id-taking route, as §7.3 of the model);
- the P2/P3 DTO field allow-list test.

---

## 8. Audit and the ops routes

### Decision 8.1 — the ops routes stay, as break-glass, and share the services

- `POST /api/ops/organizations` and `POST /api/ops/organizations/{slug}/admin-invite` **stay**, unchanged in
  contract. Their core moves into `OrganizationProvisioningService` (create) and the existing invite
  service (re-issue), which take an **actor**: `Actor.OpsSecret` or `Actor.PlatformAdmin(id)`. The ops
  endpoints and the platform endpoints are thin callers of the same code, so the rules (#847's refusals,
  CR-001, slug allocation) cannot drift.
- **New break-glass routes**, same gate (bootstrap secret, pre-auth, limiter, `no-store`):
  - `POST /api/ops/platform-sessions/revoke-all` — revoke every live `platform` session;
  - `POST /api/ops/platform-admins/{entraObjectId}/disable {reason}` and `…/enable {reason}` — the kill
    switch for when no platform admin can sign in;
  - `POST /api/ops/organizations/{slug}/disable {reason, confirmSlug, force?}` and `…/enable {reason}` — the
    same service as P6/P7; `force: true` is accepted **only here** and skips the live-exercise precondition
    by first pausing each live exercise as a **system** actor (audited per exercise), for abuse or legal
    emergencies (§13 D4).
- **Production posture:** the bootstrap secret stays in Key Vault, **every successful ops call raises an
  alert** (App Insights alert rule on the `platform.ops.*` audit kinds, §8.3), and the runbook says to rotate
  the secret after each break-glass use. `bootstrap-exercise` stays non-production only, unchanged.
- **Once the console ships,** `docs/OPERATE.md` moves the ops `curl` recipes under a "Break-glass" heading
  and points day-to-day provisioning at the console.

### Decision 8.2 — two audit trails, dual-written

- **New `PlatformAuditEvent` table** (not scoped; read only by `Features/Platform/`): `Id`, `Kind`,
  `Outcome`, `ActorKind` (`platformAdmin` | `opsSecret` | `system`), `ActorPlatformAdminId?`,
  `TargetOrganizationId?`, `TargetPlatformAdminId?`, `Payload` (JSON; never a token, link, secret or
  password), `IpHash`, `CorrelationId`, `OccurredAt`.
- **Kinds:** `platform.signin.succeeded`, `platform.signin.refused` (with the internal reason),
  `platform.session.revoked-all`, `platform.org.created`, `platform.org.invite-reissued`,
  `platform.org.disabled`, `platform.org.enabled`, `platform.org.disable-refused`, `platform.admin.disabled`,
  `platform.admin.enabled`, `platform.access.refused` (a platform route hit by a non-platform session, with
  the session kind but no token). Ops-secret calls use the same kinds with `ActorKind = opsSecret`.
- **Every action that affects an organization is also written to that org's `OrgAuditEvent`,** in the same
  transaction, with `ActorPersonId = null` and the payload `{actor: "platform", platformAdminDisplayName,
  reason}`. The customer's own audit view therefore shows that Dynamis created, re-invited, disabled or
  re-enabled their organization, and who. The ops create's existing `org.organization.created` event gains
  `{actor: "ops"}`.
- **Append-only by API:** no route updates or deletes either table. Retention: kept for the life of the
  deployment (§13 D7).

### Decision 8.3 — a copy outside the database

Every `PlatformAuditEvent` is also emitted as a structured log event (`PlatformAudit` category) to
Application Insights, so an attacker with database write access cannot silently erase the record. Alert
rules (in infra): any `platform.org.disabled`, any `opsSecret` actor, any `platform.admin.*`, and more than
5 `platform.signin.refused` in 10 minutes.

---

## 9. Contract and schema changes the orchestrator must clear

| Kind | Item |
|---|---|
| **EF migration** `PlatformAdminFoundation` | `PlatformAdmins` table (unique `EntraObjectId`); `Sessions.PlatformAdminId` (nullable FK) + the kind/shape check constraint (§2.2); `PlatformAuditEvents` table; `Organizations.DisabledAt`, `DisabledReason`, `DisabledByPlatformAdminId`. Hand-written SQL in `EXEC` per OPERATE.md; reversible `Down`. No backfill: no existing row changes |
| **Frozen shared type** | `SessionDto` / frontend `Session`: `world` adds `'platform'`, `scope` adds `'platform'`, `role` adds `'platformAdmin'` as a third discriminated arm; `exerciseId`, `personId` null for it; `isSessionRole` accepts only `('platform','platformAdmin')` for it, with tests that mixed combinations are rejected. Posted on the feature issue before story 01 merges |
| **Program.cs** | `AddPlatformAdmin(configuration)` + `MapPlatformEndpoints()`; the platform host binding branch in `SessionAuthenticationMiddleware`; the new ops routes; all in the wiring commit |
| **App.tsx** | host switch: on `PlatformConsole:Host` mount only the platform route tree; never the participant or staff trees |
| **Config** | `PlatformConsole:Host`, `PlatformConsole:Entra:TenantId`, `:ApiAppId` (audience), `:RequiredAppRole` (`Pulse.PlatformAdmin`), `:RequiredAuthContext?`; frontend `VITE_PLATFORM_ENTRA_CLIENT_ID`, `VITE_PLATFORM_ENTRA_TENANT_ID`, `VITE_PLATFORM_API_SCOPE`. None is a secret (PKCE public client; the API validates tokens and holds no client secret) |
| **Dependencies** | backend `Microsoft.IdentityModel.Protocols.OpenIdConnect`, `Microsoft.IdentityModel.JsonWebTokens`; frontend `@azure/msal-browser`, `@azure/msal-react` |
| **Infra** | the platform custom domain on the SWA (after #322), DNS, two Entra app registrations (SPA + API, per environment), the conditional-access policy (Dynamis IT), alert rules (§8.3) |

---

## 10. MFA, SSO and step-up

### Decision 10.1 — MFA is mandatory and enforced twice

1. **Entra conditional access** (Dynamis IT): the Pulse platform app requires MFA (phishing-resistant
   methods preferred: FIDO2 or Windows Hello), and a compliant or hybrid-joined device if Dynamis has that
   policy for other admin tools.
2. **Pulse checks the token** (§4.1 step 3): no `mfa` in `amr` (or no required `acrs`) → refused. A
   conditional-access gap therefore fails closed in Pulse rather than letting a password-only token through.

### Decision 10.2 — step-up for destructive actions

P6 (disable) and P8 (disable a platform admin) require an Entra authentication **no older than 10 minutes**.
The SPA requests a fresh token with `prompt=login` (or `max_age=600`) and sends it in a
`X-Platform-Step-Up` header; the API validates it exactly as in §4.1, checks its `oid` equals the session's
admin, and checks `auth_time` is within 10 minutes. Missing or stale → `401 {"error":"step-up-required"}`,
and the SPA re-prompts.

### Decision 10.3 — SSO scope

SSO is for the platform role only. Customer staff sign-in is unchanged (Pulse password; Entra for customers
remains the future provider behind `IIdentityProvider`, COR-014). Nothing here adds an Entra path to
`/api/auth/staff/login`.

---

## 11. Threat model

Assets: (1) the set of customer organizations and their availability, (2) the ability to become an org admin
of any organization, (3) customer exercise content and people data, (4) the platform audit trail.

| # | Threat | Vector | Controls | Residual |
|---|---|---|---|---|
| T1 | Platform admin account taken over | phished Dynamis credentials | Entra MFA + conditional access (§10.1), Pulse `amr` check, PIM time-boxing (D3), alerts on sign-in refusals (§8.3) | an attacker with a live MFA session can do P4–P8 for ≤ 60 min; see T2–T4 for the blast radius |
| T2 | **Taking over a customer org** | P5 to an attacker address; "add org admin" | P5 only re-sends to the **already-named, never-activated** admin email; no route adds or changes an org admin's email (§6.3); every invite is dual-audited into the customer's own log | the CR-001 window (no mailer) returns the link to the platform admin for a never-activated admin. Closes when #895 turns the mailer on; recommend no production org is provisioned before that (D1) |
| T3 | Reading customer content | any platform route | no route exists; architecture test forbids exercise-scoped types in `Features/Platform/`; DTO allow-lists; counts not names (§7.2) | a future story could add a route; the arch test and code review are the gate |
| T4 | Denial of service: mass disable | compromised admin disables every org | live-exercise precondition (a running exercise cannot be disabled), step-up per disable, 10/min write limiter **plus** a 5-per-hour disable cap per admin, alert on every disable, re-enable is one call | up to 5 idle orgs disabled per hour until someone notices the alert |
| T5 | Confused deputy across scopes | platform token on `/api/org/*`, `/api/staff/*`, participant routes or the hub | kind-gated by construction (§2.2: no tenant, no exercise, no staff caller), platform host binding (§5.2), role-matrix and isolation tests (§7.3) | — |
| T6 | Escalation from a customer org to platform | org admin, or an XSS in the org console | separate table, kind, host and origin; no route converts a session; the grant is an Entra `oid`, never an email; the platform family returns a bare 404 to every other kind | — |
| T7 | Stolen platform session token | XSS on the platform host, a log, a screenshot | 60-min absolute lifetime, no refresh token, platform-host binding, strict CSP on a host with almost no customer content, `no-store`, the kill switch and revoke-all | a token used from the platform origin within its hour |
| T8 | Forged or replayed Entra token | token from another tenant or app, old token | signature, `iss`/`tid`/`aud`/`roles`/`amr`/`iat` checks (§4.1); single-tenant registration; the Entra token is never stored | — |
| T9 | Offboarding lag | a leaver keeps access | Entra is the grant; re-checked at every exchange (≤ 60 min); the Pulse kill switch for immediate effect | ≤ 60 min if nobody uses the kill switch |
| T10 | Bootstrap secret leak | config leak, old shell history | unchanged scope; now needed only for break-glass, so it can be rotated after each use; an alert on every successful ops call (§8.1); `force` disable only here | the secret holder can still create orgs and re-issue first-admin invites, as today |
| T11 | Audit tampering or gaps | DB write access, a missing write | append-only API, dual write to the customer's log, App Insights copy (§8.3), refused attempts audited | someone with both DB and App Insights admin rights |
| T12 | Disable race | a sign-in that commits during a disable | org-row lock ordering (§6.4), revoke-in-transaction, tests for both orderings | — |
| T13 | Enumeration of organizations | probing slugs or the platform routes | the platform family is a bare 404 to non-platform callers and on non-platform hosts; staff sign-in never reveals a disabled org (§6.4) | — |
| T14 | Customer data exposure in the console itself | org names, admin names and emails on screen | the minimum needed for P3/P5; no exercise names; no-store; Dynamis staff already hold this data for billing | accepted |

---

## 12. Review record

*(Filled in as reviews land: the `code-review` agent and a fresh Sonnet cold review, both focused on
security and isolation.)*

---

## 13. Open decisions for Tom

Each has a recommendation. The text above assumes the recommendation.

| # | Decision | Options | Recommendation |
|---|---|---|---|
| **D1** | **Sign-in for platform admins** | (a) Entra ID SSO in the Dynamis tenant, MFA by conditional access, grant by app role; (b) Pulse password + mandatory TOTP, grant by a Pulse table; (c) keep the Dynamis allowlist provider | **(a).** Offboarding, MFA and PIM come from Entra; Pulse has no MFA to reuse, and building TOTP first for the most privileged role is the wrong order. Needs Dynamis IT for two app registrations and a CA policy per environment. **Also:** no *production* organization is provisioned through the console until #895's mailer is on, so CR-001's copy-link never applies to a real customer |
| **D2** | **"Recover an org with no working admin"** (add a new org admin to an existing org) | (a) no route in v1, console or ops; (b) in the console, only when the org has no active org admin, with reason, step-up and dual audit | **(a) for v1.** It is the one action that lets a platform admin become, or appoint, an org admin of an existing customer, i.e. reach their content. Neither the console nor ops gets a route for it in v1. When the named admin never activated, P5 already covers it. Any other case (every org admin left or was disabled) is rare: handle the first real one as its own story, with the customer's written request on file |
| **D3** | **PIM** | (a) the app role is only reachable through an Entra PIM-eligible group (time-boxed activation with justification); (b) standing assignment | **(a)** if Dynamis's Entra licence includes PIM (Entra ID P2); otherwise (b) with a quarterly access review. Pulse is the same either way |
| **D4** | **Disabling an org with a live or paused exercise** | (a) refuse in the console; break-glass `force` on the ops route pauses them as a system actor; (b) allow in the console with a typed confirmation; (c) always refuse | **(a).** A platform admin should not be one click away from stopping a customer's live exercise; the customer's controller ends it. The ops `force` covers abuse or legal emergencies |
| **D5** | **Platform host** | (a) separate origin `platform.<domain>`; (b) `/platform` on the staff console host (#836) | **(a)**, provisioned alongside #836 (same SWA, second custom domain, after #322). (b) shares an origin and `sessionStorage` with every org console, so an XSS in customer-facing staff UI would reach platform tokens |
| **D6** | **Rename, slug change, delete and export** | in v1 or later | **Later.** Rename is low-risk and can be a small follow-up story; slug change breaks bookmarked `/o/{slug}` links and needs a redirect plan; delete needs a retention and export policy first |
| **D7** | **Audit retention** | keep forever; or N years | **Keep forever** in the table (it is small: tens of rows a month); App Insights per its own retention |
| **D8** | **Who builds it, and when** | after #322 + #836 + #895, or in parallel | **API stories (01–09) in parallel now** (inert until configured); **console stories (10–12) after #322 is on UAT**; production use after #895 (D1) |
